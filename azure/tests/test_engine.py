import io
import json
import sys
from pathlib import Path
import unittest
from unittest.mock import patch
import zipfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'function'))
from engine import DeepSeekOutputLimit, extract, generate, evaluate, source_text, upload_submission
from scanner import ApiError, ScanError


class ProgressPortal:
    def __init__(self):
        self.questions = []
        self.attempts = 0
        self.stages = []

    def call(self, action, body):
        assert action == 'jobs/generation-progress'
        stage = body['stage']
        self.stages.append(stage)
        if stage == 'batch_checked':
            self.attempts += 1
            seen = {q['prompt'] for q in self.questions}
            for candidate in body['candidates']:
                if candidate['prompt'] not in seen:
                    self.questions.append(candidate)
                    seen.add(candidate['prompt'])
        return {'questions': self.questions, 'attempts': self.attempts, 'exhausted': self.attempts >= 4}


class EngineTests(unittest.TestCase):
    def test_office_yaml_script_extraction_and_image_metadata_in_source_text(self):
        f = io.BytesIO()
        with zipfile.ZipFile(f, 'w') as z:
            z.writestr('word/document.xml', '<w:document xmlns:w="word"><w:t>Safe Git notes</w:t></w:document>')
        self.assertEqual(extract(f.getvalue(), 'notes.docx'), 'Safe Git notes')
        self.assertEqual(extract(b'not an OCR document', 'notes.png'), '')
        self.assertEqual(extract(b'apiVersion: v1\nkind: Pod', 'pod.yaml'), 'apiVersion: v1\nkind: Pod')
        self.assertEqual(extract(b'#!/bin/bash\nkubectl get pods', 'deploy.sh'), '#!/bin/bash\nkubectl get pods')

        text = source_text(None, {
            'payload': {
                'resources': [
                    {'kind': 'image', 'title': 'VPC Peering Diagram', 'topic': 'Azure Networking', 'body': ''},
                    {'kind': 'guide', 'title': 'AKS Cluster Creation Guide', 'topic': 'Kubernetes', 'body': 'az aks create --resource-group rg-arks --name aks-prod --node-count 3 --enable-managed-identity'},
                ]
            }
        })
        self.assertIn('[Architecture Diagram / Visual Reference: VPC Peering Diagram - Topic: Azure Networking]', text)
        self.assertIn('az aks create --resource-group rg-arks', text)

    def test_video_link_is_not_treated_as_transcript(self):
        with self.assertRaises(ScanError):
            source_text(None, {'payload': {'resources': [{'kind': 'recording', 'title': 'Class', 'body': 'Watch this recording'}]}})

    def test_mixed_generation_preserves_requested_types_and_batches_20_plus_questions(self):
        calls = []

        def mock_ai(system, content):
            data = json.loads(content)
            calls.append(data['requested_types'])
            self.assertIn('YAML manifests', system)
            base_idx = len(data['earlier_questions'])
            return {
                'questions': [
                    {'type': t, 'prompt': f'Question {base_idx + i + 1} ({t}): Explain Kubernetes pod deployment'}
                    for i, t in enumerate(data['requested_types'])
                ]
            }

        all_types = ['mcq', 'multi_select', 'true_false', 'fill_blank', 'short_answer', 'scenario', 'code', 'matching', 'ordering']
        portal = ProgressPortal()
        with patch('engine.source_text', return_value='approved class notes ' * 50), patch('engine.deepseek', side_effect=mock_ai):
            qs = generate(portal, {'id': 'job', 'lease': 'lease', 'payload': {'count': 22, 'question_types': all_types}})['questions']

        self.assertEqual(len(qs), 22)
        self.assertEqual([len(batch) for batch in calls], [10, 10, 2])
        self.assertEqual([q['type'] for q in qs[:9]], all_types)
        self.assertEqual(portal.stages[0], 'reading_sources')
        self.assertEqual(portal.stages[-1], 'finishing_draft')

    def test_generation_rejects_duplicate_questions(self):
        def mock_dup(system, content):
            data = json.loads(content)
            return {'questions': [{'type': t, 'prompt': 'Same prompt repeated'} for t in data['requested_types']]}

        with patch('engine.source_text', return_value='approved class notes ' * 50), patch('engine.deepseek', side_effect=mock_dup):
            with self.assertRaises(ScanError):
                generate(ProgressPortal(), {'id': 'job', 'lease': 'lease', 'payload': {'count': 2, 'question_types': ['mcq']}})

    def test_weekly_worker_reviews_the_full_draft_and_replaces_rejected_questions(self):
        portal = ProgressPortal()
        stages = []
        call_base = portal.call
        review_passes = 0
        truncated = False

        def checkpoint(action, body):
            nonlocal review_passes
            stages.append(body['stage'])
            if body['stage'] == 'reviewing_uniqueness':
                return {'review': {'system': 'Check for paraphrases', 'input': {'draft': portal.questions}}}
            if body['stage'] == 'uniqueness_checked':
                if not body['review_result']['decisions']:
                    raise ApiError(400)
                review_passes += 1
                rejected = [d['index'] for d in body['review_result']['decisions'] if d['duplicate_of']]
                portal.questions = [q for index, q in enumerate(portal.questions) if index not in rejected]
                return {'questions': portal.questions, 'attempts': portal.attempts,
                        'uniqueness_reviewed': not rejected, 'rejected_prompts': ['Rephrased question'] if rejected else []}
            progress = call_base(action, body)
            if review_passes == 1:
                progress['rejected_prompts'] = ['Rephrased question']
            return progress

        def provider(system, content):
            nonlocal truncated
            data = json.loads(content)
            if 'draft' in data:
                if review_passes == 0 and 'zero-based integer indices' not in system:
                    return {'decisions': []}
                return {'decisions': [
                    {'index': i, 'duplicate_of': 'draft:0' if i == 1 and review_passes == 0 else None}
                    for i in range(len(data['draft']))
                ]}
            if data['earlier_questions']:
                self.assertEqual(data['rejected_questions_to_avoid'], ['Rephrased question'])
                if not truncated:
                    truncated = True
                    raise DeepSeekOutputLimit('Incomplete output')
                prompts = ['Replacement question']
            else:
                prompts = ['Original question', 'Rephrased question']
            return {'questions': [{'type': 'mcq', 'prompt': prompt} for prompt in prompts]}

        with patch.object(portal, 'call', side_effect=checkpoint), patch('engine.source_text', return_value='approved notes ' * 20), patch('engine.deepseek', side_effect=provider):
            result = generate(portal, {'id': 'job', 'lease': 'lease', 'payload': {'kind': 'weekly', 'count': 2}})
        self.assertEqual([q['prompt'] for q in result['questions']], ['Original question', 'Replacement question'])
        self.assertEqual(stages.count('reviewing_uniqueness'), 2)
        self.assertEqual(stages.count('uniqueness_checked'), 3)
        self.assertTrue(truncated)
        self.assertEqual(stages[-1], 'finishing_draft')

    def test_evaluation_carries_rubric_marks_and_diagnostic_summary(self):
        call_count = {'n': 0}

        def mock_ai(system, content):
            call_count['n'] += 1
            if 'attempt_digest' in content:
                digest = json.loads(content)['attempt_digest']
                self.assertEqual(len(digest), 2)
                return {
                    'strengths': ['Strong Kubernetes rollout command knowledge'],
                    'improvements': ['Include rollout status verification and readiness checks'],
                    'recommendations': [
                        {
                            'title': 'Kubernetes Deployments Official Docs',
                            'category': 'official_doc',
                            'url': 'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/',
                            'description': 'Review kubectl rollout undo and status commands.',
                        },
                        {
                            'title': 'Batch Class Notes & Recording — Kubernetes',
                            'category': 'notes',
                            'url': '',
                            'description': 'Revisit Topic 4 notes on zero-downtime rollbacks.',
                        },
                    ],
                }
            d = json.loads(content)
            self.assertEqual(d[0]['question']['rubric'], 'Explain rollback')
            self.assertIn('execute code', system)
            self.assertIn('full marks to concise, correct answers', system)
            return {'feedback': [{'marks': 5, 'feedback': 'Add verification.'}, {'marks': 10, 'feedback': 'Correct YAML.'}]}

        with patch('engine.deepseek', side_effect=mock_ai):
            r = evaluate({
                'payload': {
                    'questions': [
                        {'type': 'code', 'prompt': 'Rollback command', 'rubric': 'Explain rollback', 'marks': 10},
                        {'type': 'scenario', 'prompt': 'Pod probe config', 'rubric': 'Liveness probe', 'marks': 10},
                    ],
                    'answers': ['kubectl rollout undo', 'livenessProbe: httpGet'],
                }
            })
        self.assertEqual(r['feedback'][0]['marks'], 5)
        self.assertEqual(r['feedback'][1]['marks'], 10)
        self.assertIn('strengths', r['summary'])
        self.assertIn('improvements', r['summary'])
        self.assertEqual(len(r['summary']['recommendations']), 2)
        self.assertEqual(r['summary']['recommendations'][0]['category'], 'official_doc')

    def test_upload_submission_honors_existing_student_folder_and_lab_answers_hierarchy(self):
        class FakeResp:
            def __init__(self, payload, content=b''):
                self._payload = payload
                self.content = content

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def json(self):
                return self._payload

        # Case 1: Reuse the canonical folder even if the same name exists at the batch root.
        calls_case1 = []

        def mock_req_case1(session, method, url, **kwargs):
            calls_case1.append((method, url, kwargs))
            if method == 'GET' and url.endswith('/drive/v3/files/root_folder_12345'):
                return FakeResp({'id': 'root_folder_12345', 'name': 'DevOps Batch 01'})
            if method == 'GET' and url.endswith('/drive/v3/files'):
                q = kwargs.get('params', {}).get('q', '')
                if 'appProperties' in q:
                    return FakeResp({'files': []})
                if "'root_folder_12345' in parents" in q:
                    return FakeResp({'files': [
                        {'id': 'old_flat_folder', 'name': 'Anil Kumar'},
                        {'id': 'existing_lab_folder', 'name': 'lab'},
                    ]})
                if "'existing_lab_folder' in parents" in q:
                    return FakeResp({'files': [{'id': 'existing_answers_folder', 'name': 'lab_answers'}]})
                if "'existing_answers_folder' in parents" in q:
                    return FakeResp({'files': [{'id': 'existing_anil_folder', 'name': 'Anil Kumar'}]})
                return FakeResp({'files': []})
            if method == 'POST' and 'upload/drive/v3/files' in url:
                return FakeResp({'id': 'uploaded_file_1'})
            raise AssertionError(f'Unexpected call: {method} {url}')

        with patch('engine.drive_session', return_value=object()), \
             patch('engine.job_file', return_value=b'%PDF-1.4 lab answer'), \
             patch('engine.request', side_effect=mock_req_case1):
            res1 = upload_submission(object(), {
                'id': 'job1',
                'lease': 'lease1',
                'payload': {
                    'submission_id': 'sub_1',
                    'folder_id': 'root_folder_12345',
                    'student_id': 'u1',
                    'student_name': 'Anil Kumar',
                    'student_folder': 'Anil Kumar',
                    'standardized_name': 'Anil_Kumar_Arks_Global_Asia_Day02_Git.pdf',
                    'file': {'id': 'f1', 'name': 'Anil_Kumar_Arks_Global_Asia_Day02_Git.pdf'},
                },
            })
        self.assertEqual(res1['url'], 'https://drive.google.com/file/d/uploaded_file_1/view')
        upload_call1 = [c for c in calls_case1 if c[0] == 'POST' and 'upload/drive/v3/files' in c[1]][0]
        body_str1 = upload_call1[2]['data'].decode('utf-8', errors='replace')
        self.assertIn('existing_anil_folder', body_str1)
        self.assertNotIn('old_flat_folder', body_str1)
        self.assertIn('Anil_Kumar_Arks_Global_Asia_Day02_Git.pdf', body_str1)

        # Case 2: General batch folder creates lab -> lab_answers -> <Full student_name>
        created_folders = []

        def mock_req_case2(session, method, url, **kwargs):
            if method == 'GET' and '/drive/v3/files/batch_root_99999' in url:
                return FakeResp({'id': 'batch_root_99999', 'name': 'DevOps Batch 01'})
            if method == 'GET' and url.endswith('/drive/v3/files'):
                return FakeResp({'files': []})
            if method == 'POST' and 'upload/drive/v3/files' in url:
                return FakeResp({'id': 'uploaded_file_2'})
            if method == 'POST' and url.endswith('/drive/v3/files'):
                folder_meta = kwargs['json']
                new_id = 'fld_' + folder_meta['name'].replace(' ', '_')
                created_folders.append((folder_meta['name'], folder_meta['parents'][0], new_id))
                return FakeResp({'id': new_id})
            raise AssertionError(f'Unexpected call: {method} {url}')

        with patch('engine.drive_session', return_value=object()), \
             patch('engine.job_file', return_value=b'%PDF-1.4 lab answer'), \
             patch('engine.request', side_effect=mock_req_case2):
            res2 = upload_submission(object(), {
                'id': 'job2',
                'lease': 'lease2',
                'payload': {
                    'submission_id': 'sub_2',
                    'folder_id': 'batch_root_99999',
                    'student_id': 'u2',
                    'student_name': 'Maya Shah',
                    'student_folder': 'Maya Shah',
                    'standardized_name': 'Maya_Shah_Arks_Global_Asia_Day01_Linux.pdf',
                    'file': {'id': 'f2', 'name': 'Maya_Shah_Arks_Global_Asia_Day01_Linux.pdf'},
                },
            })
        self.assertEqual(res2['url'], 'https://drive.google.com/file/d/uploaded_file_2/view')
        self.assertEqual(created_folders, [
            ('lab', 'batch_root_99999', 'fld_lab'),
            ('lab_answers', 'fld_lab', 'fld_lab_answers'),
            ('Maya Shah', 'fld_lab_answers', 'fld_Maya_Shah'),
        ])


if __name__ == '__main__':
    unittest.main()
