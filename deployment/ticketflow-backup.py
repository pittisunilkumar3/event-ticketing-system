#!/usr/bin/env python3
"""TicketFlow local backup: backup | verify BUNDLE | restore BUNDLE (Python 3.6+, GNU tar).

  ticketflow-backup.py                       take a backup (hourly timer, root only)
  ticketflow-backup.py verify BUNDLE         re-check checksums, dump footer, archive safety
  ticketflow-backup.py restore BUNDLE --target-dir DIR (--db-socket S | --db-host H --db-port P)
                                             extract files into an empty DIR and load the
                                             databases into a SCRATCH MariaDB (never the live one)

Bundle /var/backups/ticketflow/ticketflow-YYYYMMDDTHHMMSSZ/ (dir 0700, files 0600):
  databases.sql.gz  platform DB + every organizations.db_name DB: ONE mariadb-dump
                    --single-transaction (one snapshot for all), routines/triggers/events, hex blobs
  files.tar.gz      paths relative to "/": the app (code, build, uploads, private, backend/.env),
                    the Node runtime, the resolved backend/node_modules, nginx/systemd/mariadb configs
  manifest.json     restore point, database list, archived paths, symlink targets, checksums
  SHA256SUMS        `sha256sum -c` compatible
Built in .partial-*, verified, then renamed: a ticketflow-* directory is always complete. A failed
run exits non-zero, publishes nothing, keeps earlier bundles and does not prune. Bundles older
than 7 days are pruned after a successful run (only own, complete ones).

RPO: binary logging is off, so a restore returns the state at manifest "restore_point" (dump start);
worst case about 1h10m of bookings/payments. The database and the files are separate, NON-atomic
snapshots (files are tarred after the dump, so uploads created in between are in the files but not
the DB, and files changed/deleted in between differ from the DB's view). Bundles stay on this host:
they do not survive loss of the disk.

Restore onto the real instance after total loss is deliberately not automated here: verify the
bundle, extract files.tar.gz with `tar -xzf ... -C /`, start an empty ticketflow-db, then
`gzip -dc databases.sql.gz | mariadb --protocol=socket --socket=/run/ticketflow-db/mysql.sock`.
"""
import argparse
import datetime
import fcntl
import gzip
import hashlib
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time

TOOL = 'ticketflow-backup'
NAME_RE = re.compile(r'^ticketflow-(\d{8}T\d{6}Z)$')
DB_RE = re.compile(r'^[A-Za-z0-9_]{1,64}$')
USE_RE = re.compile(rb'^USE `([^`\r\n]{1,64})`;', re.M)
APP_EXCLUDES = ('.npm', 'frontend/node_modules', 'backend_tmp_check', '.git', '*/.git', '*.log')
STALE_RE = re.compile(r'^\.(partial|trash)-ticketflow-\d{8}T\d{6}Z$')
PRODUCTION_SOCKET = '/run/ticketflow-db/mysql.sock'
SYSTEM_DBS = frozenset(['information_schema', 'mysql', 'performance_schema', 'sys'])
DEFAULT_CONFIGS = ':'.join([
    '/etc/ticketflow/mariadb.cnf',
    '/etc/nginx/conf.d/ticket.cinica.org.conf',
    '/etc/nginx/conf.d/ticket.cinematicaexpo.com.conf',
    '/etc/systemd/system/ticketflow.service',
    '/etc/systemd/system/ticketflow-db.service',
    '/etc/systemd/system/ticketflow-backup.service',
    '/etc/systemd/system/ticketflow-backup.timer',
])
EXIT_FAILED, EXIT_LOCKED = 1, 75
TAR_ATTEMPTS, TAR_RETRY_DELAY = 2, 2


class BackupError(Exception):
    pass


def log(message):
    print('%s: %s' % (TOOL, message), flush=True)


def now():
    return datetime.datetime.now(datetime.timezone.utc)


def iso(when):
    return when.strftime('%Y-%m-%dT%H:%M:%SZ')


class Config(object):
    def __init__(self, env):
        get = env.get
        self.root = os.path.abspath(get('TICKETFLOW_ROOT') or '/opt/ticketflow')
        self.app = os.path.join(self.root, 'app')
        self.runtime = os.path.join(self.root, 'runtime')
        self.backup_dir = os.path.abspath(get('TICKETFLOW_BACKUP_DIR') or '/var/backups/ticketflow')
        self.socket = get('TICKETFLOW_DB_SOCKET') or '/run/ticketflow-db/mysql.sock'
        self.live_port = 3317
        self.dump_bin = get('TICKETFLOW_DUMP_BIN') or shutil.which('mariadb-dump') or shutil.which('mysqldump')
        self.client_bin = get('TICKETFLOW_CLIENT_BIN') or shutil.which('mariadb') or shutil.which('mysql')
        self.tar_bin = get('TICKETFLOW_TAR_BIN') or 'tar'
        self.configs = [p for p in (get('TICKETFLOW_CONFIG_FILES') or DEFAULT_CONFIGS).split(':') if p]
        self.retention_days = int(get('TICKETFLOW_BACKUP_RETENTION_DAYS') or 7)
        self.min_free_mb = int(get('TICKETFLOW_BACKUP_MIN_FREE_MB') or 512)
        self.allow_nonroot = get('TICKETFLOW_BACKUP_ALLOW_NONROOT') == '1'

    def connection(self):
        # Root authenticates over the unix socket: no password on any command line.
        if not self.client_bin or not self.dump_bin:
            raise BackupError('mariadb / mariadb-dump not found in PATH')
        return ['--no-defaults', '--protocol=socket', '--socket=' + self.socket, '--user=root']


def run(argv, timeout=300):
    try:
        proc = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              universal_newlines=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise BackupError('%s failed: %s' % (os.path.basename(argv[0]), exc))
    return proc


def fsync_path(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_file(path, data):
    with open(path, 'xb') as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


# ------------------------------------------------------------------ databases

def sql(cfg, query):
    proc = run([cfg.client_bin] + cfg.connection() + ['--batch', '--skip-column-names', '-e', query])
    if proc.returncode != 0:
        raise BackupError('database query failed: %s' % proc.stderr.strip()[-300:])
    return [line.split('\t') for line in proc.stdout.splitlines() if line]


def platform_db(cfg):
    name = 'ticketing_db'  # the app's own default
    try:
        with open(os.path.join(cfg.app, 'backend', '.env'), encoding='utf-8') as handle:
            for line in handle:
                if line.startswith('DB_NAME='):
                    name = line.split('=', 1)[1].strip().strip('"\'')
    except OSError:
        pass
    if not DB_RE.match(name) or name in SYSTEM_DBS:
        raise BackupError('invalid platform database name')
    return name


def discover(cfg, platform):
    existing = set(row[0] for row in sql(cfg, 'SELECT schema_name FROM information_schema.schemata'))
    if platform not in existing:
        raise BackupError('platform database %s does not exist' % platform)
    names = set([platform])
    for row in sql(cfg, 'SELECT id, status, db_name FROM `%s`.organizations' % platform):
        if len(row) != 3:
            raise BackupError('unexpected organizations row')
        org_id, status, name = row
        if not DB_RE.match(name) or name in SYSTEM_DBS:
            raise BackupError('organization %s has an invalid db_name; refusing an incomplete backup' % org_id)
        if name in existing:
            names.add(name)
        elif status in ('active', 'suspended'):
            raise BackupError('database of %s organization %s is missing' % (status, org_id))
    return [platform] + sorted(names - set([platform]))


def dump(cfg, partial, platform):
    """One dump process = one snapshot for every database. If an organization appeared while
    dumping, the platform rows may reference a database that was not dumped: dump again."""
    target = os.path.join(partial, 'databases.sql.gz')
    for _ in range(2):
        databases = discover(cfg, platform)
        started = now()
        argv = [cfg.dump_bin] + cfg.connection() + [
            '--single-transaction', '--skip-lock-tables', '--quick', '--routines', '--triggers', '--events',
            '--hex-blob', '--default-character-set=utf8mb4', '--databases'] + databases
        if os.path.exists(target):
            os.unlink(target)
        with open(target, 'xb') as raw, tempfile.TemporaryFile() as err:
            proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err)
            try:
                with gzip.GzipFile(filename='', fileobj=raw, mode='wb', compresslevel=1, mtime=0) as gz:
                    for chunk in iter(lambda: proc.stdout.read(1 << 20), b''):
                        gz.write(chunk)
                code = proc.wait()
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
                proc.stdout.close()
            raw.flush()
            os.fsync(raw.fileno())
            err.seek(0)
            message = err.read()[-300:].decode('utf-8', 'replace').strip()
        if code != 0:
            raise BackupError('database dump exited with status %d: %s' % (code, message))
        if set(discover(cfg, platform)) <= set(databases):
            return databases, started
        log('an organization was created during the dump; dumping again')
    raise BackupError('database set kept changing while dumping')




def scan_dump(path, databases):
    seen, carry, tail = set(), b'', b''
    try:
        with gzip.open(path, 'rb') as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b''):
                buf = carry + chunk
                seen.update(m.decode('utf-8', 'replace') for m in USE_RE.findall(buf))
                carry, tail = buf[-256:], (tail + chunk)[-4096:]
    except (OSError, EOFError) as exc:
        raise BackupError('databases.sql.gz is corrupt: %s' % exc)
    if b'-- Dump completed' not in tail:
        raise BackupError('database dump has no completion footer (truncated)')
    missing = [d for d in databases if d not in seen]
    if missing:
        raise BackupError('database dump lacks: %s' % ', '.join(missing))


# ---------------------------------------------------------------------- files

def under(path, parent):
    return path == parent or path.startswith(parent.rstrip('/') + '/')


def archive_paths(cfg):
    """Explicit resolved paths. Everything except configs must live under the install root."""
    root = os.path.realpath(cfg.root)
    wanted = [os.path.realpath(cfg.app), os.path.realpath(cfg.runtime),
              os.path.realpath(os.path.join(cfg.app, 'backend', 'node_modules'))]
    for path in wanted:
        if not under(path, root) or path == root or not os.path.isdir(path):
            raise BackupError('%s is missing or outside %s' % (path, root))
    if not os.path.isfile(os.path.join(wanted[0], 'backend', '.env')):
        raise BackupError('backend/.env (encryption key) not found')
    missing = []
    for config in cfg.configs:
        if os.path.lexists(config) and os.path.isfile(config):
            wanted.append(os.path.realpath(config))
        else:
            missing.append(config)
    paths = []
    for path in sorted(set(wanted)):
        if not any(under(path, kept) for kept in paths):
            paths.append(path)
    links = {}
    for link in [cfg.app, cfg.runtime, os.path.join(cfg.app, 'backend', 'node_modules')] + cfg.configs:
        if os.path.islink(link):
            links[link] = os.readlink(link)
    return paths, missing, links


def archive(cfg, partial, paths):
    """Symlinks are stored, never followed; hard links are stored as file content. Caches/VCS/logs
    are excluded by anchored paths under the app only (never from the explicit runtime/deps paths).
    Any tar failure, including 'file changed as we read it', aborts instead of publishing a torn
    archive."""
    target = os.path.join(partial, 'files.tar.gz')
    app = os.path.realpath(cfg.app).lstrip('/')
    excludes = ['--exclude=%s/%s' % (app, rel) for rel in APP_EXCLUDES]
    argv = ([cfg.tar_bin, '--use-compress-program=gzip -1', '--hard-dereference', '--anchored', '--wildcards',
             '--wildcards-match-slash'] + excludes + ['-C', '/', '-cf', target] + [p.lstrip('/') for p in paths])
    for attempt in range(TAR_ATTEMPTS):
        if os.path.exists(target):
            os.unlink(target)
        proc = run(argv, timeout=3600)
        if proc.returncode == 0:
            return
        log('tar exited %d (%s)' % (proc.returncode, proc.stderr.strip()[-200:]))
        if attempt + 1 < TAR_ATTEMPTS:
            time.sleep(TAR_RETRY_DELAY)
    raise BackupError('files changed or were unreadable while archiving; nothing published')


def check_members(tar_path):
    """Reject traversal, unsupported types and entries below an archived symlink."""
    names, links = [], set()
    try:
        with tarfile.open(tar_path, 'r:gz') as tar:
            for member in tar:
                name = member.name.rstrip('/')
                if not name or name.startswith('/') or '..' in name.split('/'):
                    raise BackupError('unsafe path in archive: %r' % member.name)
                if not (member.isreg() or member.isdir() or member.issym()):
                    raise BackupError('unsupported member in archive: %r' % member.name)
                names.append(name)
                if member.issym():
                    links.add(name)
    except (tarfile.TarError, OSError, EOFError) as exc:
        raise BackupError('files.tar.gz is corrupt: %s' % exc)
    for name in names:
        parts = name.split('/')
        if any('/'.join(parts[:i]) in links for i in range(1, len(parts))):
            raise BackupError('archive writes through symlink: %r' % name)
    return set(names)


# --------------------------------------------------------------------- bundle

def verify_bundle(path):
    try:
        names = sorted(os.listdir(path))
        if not stat.S_ISDIR(os.lstat(path).st_mode):
            raise OSError('not a directory')
        for name in names:
            if not stat.S_ISREG(os.lstat(os.path.join(path, name)).st_mode):
                raise BackupError('%s is not a regular file' % name)
        sums = {}
        with open(os.path.join(path, 'SHA256SUMS'), encoding='utf-8') as handle:
            for line in handle:
                digest, _, name = line.rstrip('\n').partition('  ')
                sums[name] = digest
        with open(os.path.join(path, 'manifest.json'), encoding='utf-8') as handle:
            manifest = json.load(handle)
    except (OSError, ValueError) as exc:
        raise BackupError('cannot read bundle %s: %s' % (path, exc))
    expected = set(['databases.sql.gz', 'files.tar.gz', 'manifest.json'])
    if set(names) != expected | set(['SHA256SUMS']) or set(sums) != expected:
        raise BackupError('bundle contents do not match SHA256SUMS')
    for name in sorted(expected):
        if sha256(os.path.join(path, name)) != sums[name]:
            raise BackupError('checksum mismatch: %s' % name)
    if manifest.get('tool') != TOOL or manifest.get('status') != 'complete':
        raise BackupError('manifest is not a complete %s manifest' % TOOL)
    scan_dump(os.path.join(path, 'databases.sql.gz'), manifest['databases'])
    members = check_members(os.path.join(path, 'files.tar.gz'))
    for needed in (manifest['app_path'].lstrip('/') + '/backend/.env',):
        if needed not in members:
            raise BackupError('%s missing from files.tar.gz' % needed)
    return manifest


def build(cfg, partial, name, started):
    databases, dump_started = dump(cfg, partial, platform_db(cfg))
    # The database and the files are separate, non-atomic snapshots; files are read after the dump.
    paths, missing, links = archive_paths(cfg)
    absent = [d for d in ('backend/uploads', 'backend/private') if not os.path.isdir(os.path.join(cfg.app, d))]
    for entry in absent:
        log('warning: %s does not exist and was not archived' % entry)
    archive(cfg, partial, paths)
    sums = ''
    manifest = {'tool': TOOL, 'format': 2, 'status': 'complete', 'bundle': name, 'host': socket.gethostname(),
                'started_at': iso(started), 'restore_point': iso(dump_started), 'databases': databases,
                'app_path': os.path.realpath(cfg.app), 'archived_paths': paths, 'symlinks': links,
                'missing_configs': missing, 'missing_data_dirs': absent, 'point_in_time_recovery': False, 'files': {}}
    for part in ('databases.sql.gz', 'files.tar.gz'):
        manifest['files'][part] = {'bytes': os.path.getsize(os.path.join(partial, part)),
                                   'sha256': sha256(os.path.join(partial, part))}
        sums += '%s  %s\n' % (manifest['files'][part]['sha256'], part)
    manifest['finished_at'] = iso(now())
    body = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode('utf-8')
    write_file(os.path.join(partial, 'manifest.json'), body)
    sums += '%s  manifest.json\n' % hashlib.sha256(body).hexdigest()
    write_file(os.path.join(partial, 'SHA256SUMS'), sums.encode('utf-8'))
    fsync_path(partial)
    verify_bundle(partial)
    return manifest


def own_bundles(directory):
    """(name, time) of real directories with our name pattern and a complete manifest."""
    found = []
    for name in os.listdir(directory):
        match = NAME_RE.match(name)
        path = os.path.join(directory, name)
        if not match or not stat.S_ISDIR(os.lstat(path).st_mode):
            continue
        try:
            with open(os.path.join(path, 'manifest.json'), encoding='utf-8') as handle:
                manifest = json.load(handle)
        except (OSError, ValueError):
            continue
        if isinstance(manifest, dict) and manifest.get('tool') == TOOL and manifest.get('status') == 'complete':
            when = datetime.datetime.strptime(match.group(1), '%Y%m%dT%H%M%SZ').replace(tzinfo=datetime.timezone.utc)
            found.append((name, when))
    return sorted(found, key=lambda item: item[1])


def prune(cfg, keep):
    cutoff = now() - datetime.timedelta(days=cfg.retention_days)
    for name, when in own_bundles(cfg.backup_dir):
        if name != keep and when < cutoff:
            trash = os.path.join(cfg.backup_dir, '.trash-' + name)
            os.rename(os.path.join(cfg.backup_dir, name), trash)   # atomic: never a half-deleted bundle
            shutil.rmtree(trash)
            log('pruned %s' % name)


def prepare_dir(cfg):
    if not os.path.lexists(cfg.backup_dir):
        os.makedirs(cfg.backup_dir, 0o700)
    st = os.lstat(cfg.backup_dir)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
        raise BackupError('%s must be a real directory owned by the running user with mode 0700' % cfg.backup_dir)
    real, app = os.path.realpath(cfg.backup_dir), os.path.realpath(cfg.app)
    if under(real, app) or under(app, real):
        raise BackupError('backup dir must not be inside (or contain) the application directory')


def run_backup(cfg):
    if os.geteuid() != 0 and not cfg.allow_nonroot:
        raise BackupError('must run as root')
    os.umask(0o077)
    prepare_dir(cfg)
    lock = os.open(os.path.join(cfg.backup_dir, '.lock'), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(lock)
        log('another backup is running')
        return EXIT_LOCKED
    try:
        return locked_backup(cfg)
    finally:
        os.close(lock)    # releases the flock: sequential backups in one process must work


def locked_backup(cfg):
    for entry in os.listdir(cfg.backup_dir):          # crashed earlier runs; only our own temp names
        path = os.path.join(cfg.backup_dir, entry)
        if STALE_RE.match(entry) and stat.S_ISDIR(os.lstat(path).st_mode):
            shutil.rmtree(path, ignore_errors=True)
    bundles = own_bundles(cfg.backup_dir)
    last = sum(os.lstat(os.path.join(cfg.backup_dir, bundles[-1][0], f)).st_size
               for f in os.listdir(os.path.join(cfg.backup_dir, bundles[-1][0]))) if bundles else 0
    free = shutil.disk_usage(cfg.backup_dir).free
    if free < max(cfg.min_free_mb << 20, 2 * last):
        raise BackupError('only %d MiB free in %s' % (free >> 20, cfg.backup_dir))
    while True:
        started = now()
        name = 'ticketflow-' + started.strftime('%Y%m%dT%H%M%SZ')
        if not os.path.lexists(os.path.join(cfg.backup_dir, name)):
            break
        time.sleep(0.25)
    partial = os.path.join(cfg.backup_dir, '.partial-' + name)
    os.mkdir(partial, 0o700)
    try:
        log('starting %s' % name)
        manifest = build(cfg, partial, name, started)
        os.rename(partial, os.path.join(cfg.backup_dir, name))
    except BaseException:
        shutil.rmtree(partial, ignore_errors=True)
        raise
    fsync_path(cfg.backup_dir)
    try:
        prune(cfg, name)
    except OSError as exc:
        log('retention error (backup itself is complete): %s' % exc)
    log('completed %s, restore point %s' % (name, manifest['restore_point']))
    return 0


# -------------------------------------------------------------------- restore

def run_restore(cfg, args):
    if bool(args.db_socket) == bool(args.db_host) or (args.db_host and not args.db_port):
        raise BackupError('give exactly one of --db-socket or --db-host with --db-port')
    if args.db_socket:
        live = os.path.realpath(args.db_socket) in [os.path.realpath(s) for s in (PRODUCTION_SOCKET, cfg.socket)]
        target_args = ['--protocol=socket', '--socket=' + args.db_socket]
    else:
        live = args.db_host in ('127.0.0.1', 'localhost', '::1') and args.db_port == cfg.live_port
        target_args = ['--protocol=tcp', '--host=' + args.db_host, '--port=%d' % args.db_port]
    if live:
        raise BackupError('refusing to restore into the live database (see module docstring for disaster recovery)')
    if not cfg.client_bin:
        raise BackupError('mariadb client not found in PATH')
    manifest = verify_bundle(args.bundle)
    target = os.path.abspath(args.target_dir)
    if os.path.islink(target):
        raise BackupError('target dir %s is a symlink' % target)
    if os.path.exists(target) and os.listdir(target):
        raise BackupError('target dir %s is not empty' % target)
    os.makedirs(target, 0o700, exist_ok=True)
    proc = run([cfg.tar_bin, '-xzf', os.path.join(args.bundle, 'files.tar.gz'), '-C', target, '--keep-old-files'], 3600)
    if proc.returncode != 0:
        raise BackupError('extraction failed: %s' % proc.stderr.strip()[-300:])
    log('files extracted to %s (paths mirror the server layout); symlinks restored as links' % target)
    errors = os.path.join(target, '.restore-sql-errors')
    with open(errors, 'wb') as err:
        client = subprocess.Popen([cfg.client_bin, '--no-defaults', '--user=%s' % (args.db_user or 'root'),
                                   '--default-character-set=utf8mb4'] + target_args,
                                  stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=err)
        try:
            with gzip.open(os.path.join(args.bundle, 'databases.sql.gz'), 'rb') as handle:
                for chunk in iter(lambda: handle.read(1 << 20), b''):
                    client.stdin.write(chunk)
            client.stdin.close()
        except BrokenPipeError:
            pass
        code = client.wait()
    if code != 0:
        with open(errors, 'rb') as err:
            raise BackupError('database load failed (%d): %s' % (code, err.read()[-300:].decode('utf-8', 'replace')))
    os.unlink(errors)
    log('databases loaded: %s (restore point %s)' % (', '.join(manifest['databases']), manifest['restore_point']))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog='ticketflow-backup', description=__doc__.split('\n')[0])
    sub = parser.add_subparsers(dest='command')
    sub.add_parser('backup')
    verify = sub.add_parser('verify')
    verify.add_argument('bundle')
    restore = sub.add_parser('restore')
    restore.add_argument('bundle')
    restore.add_argument('--target-dir', required=True)
    restore.add_argument('--db-socket')
    restore.add_argument('--db-host')
    restore.add_argument('--db-port', type=int)
    restore.add_argument('--db-user')
    args = parser.parse_args(argv)
    cfg = Config(os.environ)
    try:
        if args.command == 'verify':
            manifest = verify_bundle(args.bundle)
            log('verified %s (restore point %s)' % (manifest['bundle'], manifest['restore_point']))
            return 0
        if args.command == 'restore':
            return run_restore(cfg, args)
        return run_backup(cfg)
    except (BackupError, OSError, KeyError, TypeError) as exc:
        log('FAILED: %s' % exc)
        return EXIT_FAILED


if __name__ == '__main__':
    sys.exit(main())
