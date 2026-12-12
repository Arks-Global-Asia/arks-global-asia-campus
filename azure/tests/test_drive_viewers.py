import copy
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'function'))
from drive_viewers import FolderPermissions, reconcile

ROOT = 'batch_root_123456'
FOLDER = 'pdf_folder_123456'


class Storage:
    def __init__(self):
        self.values = {}

    def load(self, key):
        return copy.deepcopy(self.values.get(key))

    def save(self, key, value):
        self.values[key] = copy.deepcopy(value)


class ViewerTests(unittest.TestCase):
    def test_enrollment_grants_and_removal_revokes_only_owned_readers(self):
        portal = Mock()
        storage = Storage()
        drive = Mock()
        prior = {'manual@example.test': {'id': 'manual', 'role': 'reader'}}
        drive.list.return_value = prior
        drive.approved_path.return_value = True
        drive.grant.return_value = 'managed'
        portal.call.return_value = {'configured': True, 'root_id': ROOT,
                                    'emails': ['student@example.test', 'manual@example.test']}
        config = {FOLDER: 'notes/pdf'}
        counts = reconcile(portal, drive, storage, config)
        self.assertEqual(counts['granted'], 1)
        drive.grant.assert_called_once_with(FOLDER, 'student@example.test')
        drive.approved_path.assert_called_once_with(FOLDER, 'notes/pdf', ROOT)
        prior['student@example.test'] = {'id': 'managed', 'role': 'reader'}
        reconcile(portal, drive, storage, config)
        self.assertEqual(drive.grant.call_count, 1)
        portal.call.return_value['emails'] = []
        counts = reconcile(portal, drive, storage, config)
        self.assertEqual(counts['revoked'], 1)
        drive.revoke.assert_called_once_with(FOLDER, 'managed')

    def test_folder_path_must_match_exact_subfolder_chain(self):
        drive = FolderPermissions(None)
        drive.metadata = Mock(side_effect=[
            {'name': 'pdf', 'mimeType': 'application/vnd.google-apps.folder',
             'parents': ['notes_123456'], 'capabilities': {'canShare': True}},
            {'name': 'notes', 'mimeType': 'application/vnd.google-apps.folder', 'parents': [ROOT]},
        ])
        self.assertTrue(drive.approved_path(FOLDER, 'notes/pdf', ROOT))
        drive.metadata = Mock(return_value={
            'name': 'docx', 'mimeType': 'application/vnd.google-apps.folder',
            'parents': ['notes_123456'], 'capabilities': {'canShare': True},
        })
        self.assertFalse(drive.approved_path(FOLDER, 'notes/pdf', ROOT))

    def test_moved_folder_removes_managed_access_instead_of_granting(self):
        portal = Mock()
        portal.call.return_value = {'configured': True, 'root_id': ROOT, 'emails': ['student@example.test']}
        drive = Mock()
        drive.approved_path.return_value = False
        drive.list.return_value = {'student@example.test': {'id': 'managed', 'role': 'reader'}}
        storage = Storage()
        storage.save('drive-viewers-' + ROOT, {FOLDER: {'student@example.test': 'managed'}})
        counts = reconcile(portal, drive, storage, {FOLDER: 'notes/pdf'})
        self.assertEqual(counts['errors'], 1)
        drive.revoke.assert_called_once_with(FOLDER, 'managed')
        drive.grant.assert_not_called()
