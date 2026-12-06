#!/usr/bin/env python3
"""Regression tests for deployment/ticketflow-backup.py (needs GNU tar + gzip).

    python3 deployment/tests/backup.test.py

Temporary directories and fake mariadb/mariadb-dump binaries only: no server, DB or network.
"""
import datetime
import gzip
import importlib.util
import io
import json
import os
import pathlib
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest import mock
import fcntl

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(os.path.dirname(HERE), 'ticketflow-backup.py')
spec = importlib.util.spec_from_file_location('ticketflow_backup', SCRIPT)
tb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tb)
SECRET = 'ENCRYPTION_KEY_super_secret_value_123'

FAKE_CLIENT = '''#!%(py)s
import json, os, sys
args = sys.argv[1:]
if '-e' not in args:                      # restore: SQL on stdin
    with open(os.environ['FAKE_RESTORE_OUT'], 'ab') as out:
        out.write(sys.stdin.buffer.read() + ('\\n--ARGS ' + json.dumps(args) + '\\n').encode())
    sys.exit(0)
query, state = args[args.index('-e') + 1], json.load(open(os.environ['FAKE_STATE']))
if query.startswith('SELECT schema_name'):
    print('\\n'.join(state['schemas']))
elif '.organizations' in query:
    for row in state['orgs']:
        print('\\t'.join(str(x) for x in row))
else:
    sys.exit(3)
'''

FAKE_DUMP = '''#!%(py)s
import json, os, sys
args = sys.argv[1:]
with open(os.environ['FAKE_ARGV_LOG'], 'a') as log:
    log.write(json.dumps(args) + '\\n')
calls = len(open(os.environ['FAKE_ARGV_LOG']).read().splitlines())
mode = os.environ.get('FAKE_DUMP_MODE', 'ok')
if mode == 'race_once' and calls == 1:    # an organization is provisioned during the dump
    state = json.load(open(os.environ['FAKE_STATE']))
    state['schemas'].append('tf_late'); state['orgs'].append([9, 'active', 'tf_late'])
    json.dump(state, open(os.environ['FAKE_STATE'], 'w'))
for name in args[args.index('--databases') + 1:]:
    sys.stdout.write('CREATE DATABASE IF NOT EXISTS `%%s`;\\nUSE `%%s`;\\nCREATE TABLE t (id int);\\n' %% (name, name))
if mode == 'fail':
    sys.stderr.write('mariadb-dump: Got error: 1045: Access denied')
    sys.exit(2)
if mode != 'truncated':
    sys.stdout.write('-- Dump completed on 2026-12-02\\n')
'''

FAKE_TAR = '''#!%(py)s
import sys
sys.stderr.write('tar: backend/uploads/a.png: file changed as we read it')
sys.exit(1)
'''


class BackupTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.t = os.path.realpath(self._tmp.name)
        self.root = os.path.join(self.t, 'opt', 'ticketflow')
        self.app = os.path.join(self.root, 'app')
        self.deps = os.path.join(self.root, 'deps', 'rt', 'node_modules')
        self.backups = os.path.join(self.t, 'backups')
        self.state = os.path.join(self.t, 'state.json')
        self.argv_log = os.path.join(self.t, 'dump.log')
        self.restore_out = os.path.join(self.t, 'restore.sql')
        for name, body in (('client', FAKE_CLIENT), ('dump', FAKE_DUMP), ('tar', FAKE_TAR)):
            self.write(os.path.join(self.t, 'bin', name), body % {'py': sys.executable}, 0o755)
        b = os.path.join(self.app, 'backend')
        self.write(os.path.join(b, '.env'), 'DB_NAME=ticketflow_prod\nENCRYPTION_KEY=%s\n' % SECRET, 0o640)
        self.write(os.path.join(b, 'server.js'), 'console.log(1)')
        self.write(os.path.join(b, 'uploads', 'a.png'), b'\x89PNG' * 50)
        self.write(os.path.join(b, 'private', 'doc.txt'), 'private')
        self.write(os.path.join(self.root, 'runtime', 'bin', 'node'), 'node-binary', 0o755)
        self.write(os.path.join(self.deps, 'pkg', 'index.js'), 'module.exports=1')
        self.write(os.path.join(self.deps, 'pkg', 'keep.log'), 'dependency data, not an app log')
        os.link(os.path.join(self.deps, 'pkg', 'index.js'), os.path.join(self.deps, 'pkg', 'index-hard.js'))
        os.symlink(self.deps, os.path.join(b, 'node_modules'))
        for noise in ('.npm/_cacache/x', 'frontend/node_modules/m/index.js', 'backend_tmp_check/probe.txt',
                      '.git/config', 'frontend/.git/HEAD', 'backend/server.log'):
            self.write(os.path.join(self.app, noise), 'noise')
        self.write(os.path.join(self.t, 'etc', 'present.conf'), 'server {}')
        os.makedirs(self.backups, 0o700)
        os.chmod(self.backups, 0o700)
        self.set_state(['ticketflow_prod', 'tf_aaa', 'tf_bbb'],
                       [[1, 'active', 'ticketflow_prod'], [2, 'active', 'tf_aaa'], [3, 'suspended', 'tf_bbb']])

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, path, data, mode=0o644):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as handle:
            handle.write(data if isinstance(data, bytes) else data.encode())
        os.chmod(path, mode)

    def set_state(self, schemas, orgs):
        with open(self.state, 'w') as handle:
            json.dump({'schemas': schemas, 'orgs': orgs}, handle)

    def env(self, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith(('TICKETFLOW_', 'FAKE_'))}
        env.update({
            'TICKETFLOW_ROOT': self.root, 'TICKETFLOW_BACKUP_DIR': self.backups,
            'TICKETFLOW_DB_SOCKET': os.path.join(self.t, 'live.sock'),
            'TICKETFLOW_DUMP_BIN': os.path.join(self.t, 'bin', 'dump'),
            'TICKETFLOW_CLIENT_BIN': os.path.join(self.t, 'bin', 'client'),
            'TICKETFLOW_CONFIG_FILES': os.path.join(self.t, 'etc', 'present.conf') + ':' + os.path.join(self.t, 'etc', 'absent.conf'),
            'TICKETFLOW_BACKUP_ALLOW_NONROOT': '1', 'TICKETFLOW_BACKUP_MIN_FREE_MB': '0',
            'FAKE_STATE': self.state, 'FAKE_ARGV_LOG': self.argv_log, 'FAKE_RESTORE_OUT': self.restore_out,
        })
        env.update(extra)
        return env

    def run_tool(self, *args, **extra):
        return subprocess.run([sys.executable, SCRIPT] + list(args), env=self.env(**extra), stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, universal_newlines=True, timeout=120)

    def bundles(self):
        return sorted(n for n in os.listdir(self.backups) if tb.NAME_RE.match(n))

    def leftovers(self):
        return [n for n in os.listdir(self.backups) if tb.STALE_RE.match(n)]

    def fake_bundle(self, age_days, complete=True):
        when = tb.now() - datetime.timedelta(days=age_days)
        name = 'ticketflow-' + when.strftime('%Y%m%dT%H%M%SZ')
        os.mkdir(os.path.join(self.backups, name), 0o700)
        self.write(os.path.join(self.backups, name, 'manifest.json'),
                   json.dumps({'tool': tb.TOOL, 'status': 'complete' if complete else 'building'}), 0o600)
        return name

    def members(self, bundle):
        with tarfile.open(os.path.join(self.backups, bundle, 'files.tar.gz'), 'r:gz') as tar:
            return {m.name: m for m in tar.getmembers()}

    def one_bundle(self):
        (name,) = self.bundles()
        return name, os.path.join(self.backups, name)

    # ------------------------------------------------------------- success
    def test_backup_contents_privacy_and_single_snapshot(self):
        result = self.run_tool()
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn(SECRET, result.stdout)
        name, path = self.one_bundle()
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o700)
        for entry in os.listdir(path):
            self.assertEqual(stat.S_IMODE(os.stat(os.path.join(path, entry)).st_mode), 0o600, entry)
        self.assertEqual(self.leftovers(), [])
        manifest = json.loads(pathlib.Path(path, 'manifest.json').read_text())
        self.assertEqual(manifest['databases'], ['ticketflow_prod', 'tf_aaa', 'tf_bbb'])
        self.assertEqual(manifest['symlinks'][os.path.join(self.app, 'backend', 'node_modules')], self.deps)
        self.assertEqual(manifest['missing_configs'], [os.path.join(self.t, 'etc', 'absent.conf')])
        calls = [json.loads(line) for line in pathlib.Path(self.argv_log).read_text().splitlines()]
        self.assertEqual(len(calls), 1)  # one process = one snapshot for all databases
        for flag in ('--single-transaction', '--routines', '--triggers', '--events', '--hex-blob'):
            self.assertIn(flag, calls[0])
        self.assertFalse([a for a in calls[0] if 'password' in a.lower() or a.startswith('-p')])
        self.assertEqual(calls[0][calls[0].index('--databases') + 1:], manifest['databases'])
        members = self.members(name)
        rel = self.app.lstrip('/')
        for wanted in (rel + '/backend/.env', rel + '/backend/uploads/a.png', rel + '/backend/private/doc.txt',
                       self.root.lstrip('/') + '/runtime/bin/node', self.deps.lstrip('/') + '/pkg/index.js',
                       os.path.join(self.t, 'etc', 'present.conf').lstrip('/')):
            self.assertIn(wanted, members)
        self.assertTrue(members[rel + '/backend/node_modules'].issym())
        for gone in ('.npm/_cacache/x', 'frontend/node_modules/m/index.js', 'backend_tmp_check/probe.txt',
                     '.git/config', 'frontend/.git/HEAD', 'backend/server.log'):
            self.assertNotIn(rel + '/' + gone, members)
        # explicit runtime/deps paths are not subject to the app-only exclusions
        self.assertIn(self.deps.lstrip('/') + '/pkg/keep.log', members)
        hard = members[self.deps.lstrip('/') + '/pkg/index-hard.js']
        self.assertTrue(hard.isreg() and not hard.islnk())   # hard links stored as content
        self.assertEqual(self.run_tool('verify', path).returncode, 0)

    def test_symlinks_in_app_tree_are_stored_not_followed(self):
        outside = os.path.join(self.t, 'outside.txt')
        self.write(outside, 'TOP-SECRET-OUTSIDE-DATA')
        os.symlink(outside, os.path.join(self.app, 'backend', 'uploads', 'escape'))
        os.symlink(self.t, os.path.join(self.app, 'backend', 'uploads', 'dir-escape'))
        self.assertEqual(self.run_tool().returncode, 0)
        name, path = self.one_bundle()
        members = self.members(name)
        base = self.app.lstrip('/') + '/backend/uploads/'
        self.assertTrue(members[base + 'escape'].issym() and members[base + 'dir-escape'].issym())
        self.assertFalse([m for m in members if m.startswith(base + 'dir-escape/')])
        with gzip.open(os.path.join(path, 'files.tar.gz'), 'rb') as handle:
            self.assertNotIn(b'TOP-SECRET-OUTSIDE-DATA', handle.read())

    def test_organization_created_during_dump_triggers_another_dump(self):
        result = self.run_tool(FAKE_DUMP_MODE='race_once')
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(len(pathlib.Path(self.argv_log).read_text().splitlines()), 2)
        manifest = json.loads(pathlib.Path(self.one_bundle()[1], 'manifest.json').read_text())
        self.assertIn('tf_late', manifest['databases'])

    # ------------------------------------------------------------- failures
    def assert_failed_cleanly(self, result, survivors):
        self.assertEqual(result.returncode, tb.EXIT_FAILED, result.stdout)
        self.assertEqual(self.bundles(), survivors)
        self.assertEqual(self.leftovers(), [])

    def test_failure_keeps_prior_bundle_and_never_prunes(self):
        self.assertEqual(self.run_tool().returncode, 0)
        (first,) = self.bundles()
        stale = self.fake_bundle(30)  # old enough to prune, must survive a failed run
        time.sleep(1.1)
        for mode in ('fail', 'truncated'):
            result = self.run_tool(FAKE_DUMP_MODE=mode)
            self.assert_failed_cleanly(result, sorted([first, stale]))
        self.assertIn('Access denied', self.run_tool(FAKE_DUMP_MODE='fail').stdout)

    def test_files_changing_while_archiving_abort_the_backup(self):
        self.assertEqual(self.run_tool().returncode, 0)
        (first,) = self.bundles()
        stale = self.fake_bundle(30)
        time.sleep(1.1)
        result = self.run_tool(TICKETFLOW_TAR_BIN=os.path.join(self.t, 'bin', 'tar'))
        self.assert_failed_cleanly(result, sorted([first, stale]))
        self.assertIn('nothing published', result.stdout)

    def test_missing_env_file_fails(self):
        os.unlink(os.path.join(self.app, 'backend', '.env'))
        self.assert_failed_cleanly(self.run_tool(), [])

    def test_organization_database_names_are_validated(self):
        for bad in ('mysql', 'tf_x`; DROP DATABASE ticketflow_prod; --', 'a-b'):
            self.set_state(['ticketflow_prod', 'mysql'], [[1, 'active', 'ticketflow_prod'], [2, 'active', bad]])
            result = self.run_tool()
            self.assert_failed_cleanly(result, [])
            self.assertIn('invalid db_name', result.stdout)
        self.assertFalse(os.path.exists(self.argv_log))

    def test_missing_live_tenant_db_fails_but_unprovisioned_is_skipped(self):
        self.set_state(['ticketflow_prod'], [[1, 'active', 'ticketflow_prod'], [2, 'active', 'tf_gone']])
        self.assert_failed_cleanly(self.run_tool(), [])
        self.set_state(['ticketflow_prod'], [[1, 'active', 'ticketflow_prod'], [2, 'provisioning', 'tf_pending']])
        self.assertEqual(self.run_tool().returncode, 0)

    def test_second_run_while_locked_exits_75(self):
        fd = os.open(os.path.join(self.backups, '.lock'), os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            result = self.run_tool()
        finally:
            os.close(fd)
        self.assertEqual(result.returncode, tb.EXIT_LOCKED, result.stdout)
        self.assertEqual(self.bundles(), [])
        self.assertFalse(os.path.exists(self.argv_log))

    def test_backup_dir_must_be_private_outside_app_and_have_space(self):
        os.chmod(self.backups, 0o755)
        self.assert_failed_cleanly(self.run_tool(), [])
        os.chmod(self.backups, 0o700)
        inside = os.path.join(self.app, 'backups')
        os.makedirs(inside, 0o700)
        self.assertEqual(self.run_tool(TICKETFLOW_BACKUP_DIR=inside).returncode, tb.EXIT_FAILED)
        result = self.run_tool(TICKETFLOW_BACKUP_MIN_FREE_MB=str(10 ** 12))
        self.assert_failed_cleanly(result, [])
        self.assertFalse(os.path.exists(self.argv_log))

    # ------------------------------------------------------------ retention
    def test_retention_prunes_only_own_complete_bundles_older_than_seven_days(self):
        old, boundary = self.fake_bundle(8), self.fake_bundle(6.9)
        incomplete = self.fake_bundle(30, complete=False)
        foreign = os.path.join(self.backups, 'ticketflow-notes')
        os.mkdir(foreign)
        self.write(os.path.join(self.backups, 'keep-me.txt'), 'x')
        outside = os.path.join(self.t, 'outside')
        self.write(os.path.join(outside, 'precious'), 'x')
        os.symlink(outside, os.path.join(self.backups, 'ticketflow-20200101T000000Z'))
        os.mkdir(os.path.join(self.backups, '.partial-ticketflow-20200101T000000Z'))   # crashed earlier run: ours
        os.mkdir(os.path.join(self.backups, '.partial-foo'))                           # not ours
        os.mkdir(os.path.join(self.backups, '.trash-foo'))
        self.write(os.path.join(self.backups, '.partial-foo', 'work'), 'x')
        self.assertEqual(self.run_tool().returncode, 0)
        remaining = self.bundles()
        self.assertNotIn(old, remaining)
        for kept in (boundary, incomplete, 'ticketflow-20200101T000000Z'):
            self.assertIn(kept, remaining)
        self.assertEqual(len(remaining), 4)   # boundary, incomplete, symlink, new bundle
        self.assertTrue(os.path.isdir(foreign) and os.path.exists(os.path.join(self.backups, 'keep-me.txt')))
        self.assertTrue(os.path.exists(os.path.join(outside, 'precious')))
        self.assertEqual(self.leftovers(), [])
        self.assertTrue(os.path.exists(os.path.join(self.backups, '.partial-foo', 'work')))
        self.assertTrue(os.path.isdir(os.path.join(self.backups, '.trash-foo')))

    # --------------------------------------------------- verify and restore
    def test_verify_detects_corruption_tampering_and_extra_files(self):
        self.assertEqual(self.run_tool().returncode, 0)
        _, path = self.one_bundle()
        target = os.path.join(path, 'databases.sql.gz')
        original = pathlib.Path(target).read_bytes()
        with open(target, 'wb') as handle:
            handle.write(original[:-12] + b'X' * 12)
        self.assertEqual(self.run_tool('verify', path).returncode, tb.EXIT_FAILED)
        with open(target, 'wb') as handle:
            handle.write(original)
        self.assertEqual(self.run_tool('verify', path).returncode, 0)
        self.write(os.path.join(path, 'extra'), 'x', 0o600)
        self.assertEqual(self.run_tool('verify', path).returncode, tb.EXIT_FAILED)

    def test_restore_loads_scratch_instance_and_refuses_live_or_dirty_targets(self):
        self.assertEqual(self.run_tool().returncode, 0)
        _, bundle = self.one_bundle()
        target = os.path.join(self.t, 'restored')
        for live in (['--db-socket', os.path.join(self.t, 'live.sock')],
                     ['--db-socket', tb.PRODUCTION_SOCKET],   # refused even though TICKETFLOW_DB_SOCKET is overridden
                     ['--db-host', '127.0.0.1', '--db-port', '3317']):
            result = self.run_tool('restore', bundle, '--target-dir', target, *live)
            self.assertEqual(result.returncode, tb.EXIT_FAILED, result.stdout)
            self.assertIn('live database', result.stdout)
            self.assertFalse(os.path.exists(target))
        scratch = os.path.join(self.t, 'scratch.sock')
        result = self.run_tool('restore', bundle, '--target-dir', target, '--db-socket', scratch)
        self.assertEqual(result.returncode, 0, result.stdout)
        restored_env = os.path.join(target, self.app.lstrip('/'), 'backend', '.env')
        self.assertIn(SECRET, pathlib.Path(restored_env).read_text())
        self.assertTrue(os.path.islink(os.path.join(target, self.app.lstrip('/'), 'backend', 'node_modules')))
        loaded = pathlib.Path(self.restore_out).read_text()
        self.assertIn('USE `tf_aaa`;', loaded)
        self.assertIn('--socket=' + scratch, loaded)
        again = self.run_tool('restore', bundle, '--target-dir', target, '--db-socket', scratch)
        self.assertEqual(again.returncode, tb.EXIT_FAILED, again.stdout)
        self.assertIn('not empty', again.stdout)

    def test_restore_refuses_symlinked_target_dir(self):
        self.assertEqual(self.run_tool().returncode, 0)
        _, bundle = self.one_bundle()
        real = os.path.join(self.t, 'real-target')
        os.mkdir(real)
        link = os.path.join(self.t, 'link-target')
        os.symlink(real, link)
        result = self.run_tool('restore', bundle, '--target-dir', link, '--db-socket', os.path.join(self.t, 'scratch.sock'))
        self.assertEqual(result.returncode, tb.EXIT_FAILED, result.stdout)
        self.assertIn('symlink', result.stdout)
        self.assertEqual(os.listdir(real), [])

    def test_sequential_backups_in_one_process_release_the_lock_fd(self):
        fake = {k: v for k, v in self.env().items() if k.startswith(('TICKETFLOW_', 'FAKE_'))}
        old_umask = os.umask(0o022)
        fds = len(os.listdir('/dev/fd'))
        try:
            with mock.patch.dict(os.environ, fake):
                cfg = tb.Config(os.environ)
                self.assertEqual(tb.run_backup(cfg), 0)
                self.assertEqual(tb.run_backup(cfg), 0)   # would be EXIT_LOCKED if the first run kept its flock
                with mock.patch.dict(os.environ, {'FAKE_DUMP_MODE': 'fail'}):
                    with self.assertRaises(tb.BackupError):
                        tb.run_backup(cfg)
                self.assertEqual(tb.run_backup(cfg), 0)   # the error path released it too
        finally:
            os.umask(old_umask)
        self.assertEqual(len(os.listdir('/dev/fd')), fds)
        self.assertEqual(len(self.bundles()), 3)

    def test_archive_member_checks_reject_traversal_links_and_devices(self):
        def archive(*members):
            path = os.path.join(self.t, 'x.tar.gz')
            with tarfile.open(path, 'w:gz') as tar:
                for info, data in members:
                    tar.addfile(info, io.BytesIO(data) if data else None)
            return path

        def reg(name):
            info = tarfile.TarInfo(name)
            info.size = 1
            return info, b'x'

        link = tarfile.TarInfo('opt/lnk')
        link.type, link.linkname = tarfile.SYMTYPE, '/etc'
        dev = tarfile.TarInfo('opt/dev')
        dev.type = tarfile.CHRTYPE
        for bad in (archive(reg('../escape')), archive(reg('/abs')),
                    archive((link, None), reg('opt/lnk/pwned')),
                    archive(reg('opt/lnk/early'), (link, None)),
                    archive((dev, None))):
            with self.assertRaises(tb.BackupError):
                tb.check_members(bad)
        self.assertIn('opt/lnk', tb.check_members(archive((link, None), reg('opt/ok'))))


if __name__ == '__main__':
    unittest.main()
