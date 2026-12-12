"""Manage only the Viewer grants created by batch enrollment sync."""
import re
from urllib.parse import quote

from scanner import ApiError, DRIVE, FOLDER, ScanError, request


def parse_folders(config):
    if not isinstance(config, dict) or not config or len(config) > 30:
        raise ScanError('Configure the student Drive subfolders.')
    if any(
        not re.fullmatch(r'[\w-]{10,200}', folder_id)
        or not isinstance(path, str)
        or any(part in ('', '.', '..') for part in path.split('/'))
        or len(path.split('/')) > 6
        for folder_id, path in config.items()
    ):
        raise ScanError('Invalid student Drive subfolder configuration.')
    return config


class FolderPermissions:
    def __init__(self, session):
        self.session = session

    def metadata(self, folder_id):
        with request(self.session, 'GET', f'{DRIVE}/{folder_id}', params={
            'fields': 'name,mimeType,parents,trashed,capabilities(canShare)',
            'supportsAllDrives': 'true',
        }) as response:
            return response.json()

    def approved_path(self, folder_id, path, root_id):
        item = self.metadata(folder_id)
        if not item.get('capabilities', {}).get('canShare'):
            raise ScanError('The Drive worker cannot share an approved folder.')
        parts = list(reversed(path.split('/')))
        for index, name in enumerate(parts):
            parents = item.get('parents') or []
            if item.get('name') != name or item.get('mimeType') != FOLDER or item.get('trashed') or len(parents) != 1:
                return False
            if index == len(parts) - 1:
                return parents[0] == root_id
            if parents[0] == root_id:
                return False
            item = self.metadata(parents[0])
        return False

    def list(self, folder_id):
        permissions = {}
        params = {'fields': 'nextPageToken,permissions(id,type,role,emailAddress,deleted)', 'supportsAllDrives': 'true', 'pageSize': 100}
        while True:
            with request(self.session, 'GET', f'{DRIVE}/{folder_id}/permissions', params=params) as response:
                page = response.json()
            for permission in page.get('permissions', []):
                if permission.get('type') == 'user' and permission.get('emailAddress') and not permission.get('deleted'):
                    permissions[permission['emailAddress'].strip().lower()] = permission
            if not page.get('nextPageToken'):
                return permissions
            params['pageToken'] = page['nextPageToken']

    def grant(self, folder_id, email):
        with request(self.session, 'POST', f'{DRIVE}/{folder_id}/permissions',
                     params={'supportsAllDrives': 'true', 'sendNotificationEmail': 'false', 'fields': 'id'},
                     json={'type': 'user', 'role': 'reader', 'emailAddress': email}) as response:
            return response.json()['id']

    def revoke(self, folder_id, permission_id):
        try:
            with request(self.session, 'DELETE', f'{DRIVE}/{folder_id}/permissions/{quote(permission_id, safe="")}',
                         params={'supportsAllDrives': 'true'}):
                pass
        except ApiError as error:
            if error.status != 404:
                raise


def reconcile(portal, drive, checkpoints, configured_folders):
    folders = parse_folders(configured_folders)
    roster = portal.call('drive-viewers')
    if not roster.get('configured'):
        return None
    root = roster['root_id']
    if not re.fullmatch(r'[\w-]{10,200}', root) or root in folders:
        raise ScanError('Invalid Drive root or a root folder in the share list.')
    emails = roster['emails']
    if any(not isinstance(email, str) or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email) for email in emails):
        raise ScanError('A batch enrollment contains an invalid email address.')

    state_key = 'drive-viewers-' + root
    state = checkpoints.load(state_key) or {}
    if root in state:
        raise ScanError('The Drive grant record contains the batch root.')
    counts = {'folders': len(folders), 'students': len(set(emails)), 'granted': 0, 'revoked': 0, 'errors': 0}
    for folder_id in sorted(set(folders) | set(state)):
        if not re.fullmatch(r'[\w-]{10,200}', folder_id):
            raise ScanError('Invalid folder in the Drive grant record.')
        try:
            approved = folder_id in folders and drive.approved_path(folder_id, folders[folder_id], root)
            if folder_id in folders and not approved:
                counts['errors'] += 1
            desired = set(emails) if approved else set()
            owned = state.setdefault(folder_id, {})
            current = drive.list(folder_id)
            for email, grant_id in list(owned.items()):
                permission = current.get(email)
                reader = permission and permission['role'] == 'reader'
                if email not in desired or (permission and not reader):
                    if reader and (grant_id is None or grant_id == permission['id']):
                        drive.revoke(folder_id, permission['id'])
                        counts['revoked'] += 1
                    del owned[email]
                    checkpoints.save(state_key, state)
            for email in sorted(desired):
                permission = current.get(email)
                if permission:
                    if email in owned and owned[email] is None and permission['role'] == 'reader':
                        owned[email] = permission['id']
                        checkpoints.save(state_key, state)
                    continue
                owned[email] = None
                checkpoints.save(state_key, state)
                owned[email] = drive.grant(folder_id, email)
                checkpoints.save(state_key, state)
                counts['granted'] += 1
        except (ApiError, ScanError):
            counts['errors'] += 1
    counts['managed'] = sum(grant is not None for folder in state.values() for grant in folder.values())
    checkpoints.save(state_key + '-status', counts)
    return counts
