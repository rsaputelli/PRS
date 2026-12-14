"""Contract delivery tests: all Gmail and Supabase calls are simulated."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from tools import contract_email as contracts
from lib import email_utils
from googleapiclient.errors import HttpError


@pytest.fixture
def delivery(tmp_path, monkeypatch):
    document = tmp_path / 'contract.docx'
    document.write_bytes(b'exact document bytes')
    client = Mock()
    calls = []
    def rpc(name, params):
        calls.append(params.copy())
        status = {'claim':'pending', 'accepted':'sent'}.get(params['p_action'], params['p_action'])
        return SimpleNamespace(execute=lambda: SimpleNamespace(data={'status': status}))
    client.rpc.side_effect = rpc
    monkeypatch.setattr(contracts, '_sb_admin', lambda: client)
    send = Mock(return_value={'id': 'gmail-123'})
    monkeypatch.setattr(contracts, 'gmail_send', send)
    invoke = lambda: contracts.send_contract_email(
        recipient_email='client@example.com',
        ctx={'gig_id':'gig-123', 'private_contract_version': 1}, docx_path=document)
    return invoke, calls, send, client


def test_acceptance_records_exact_document_and_receipt(delivery):
    invoke, calls, send, _ = delivery
    assert invoke() == {'id': 'gmail-123'}
    assert [c['p_action'] for c in calls] == ['claim', 'accepted']
    assert calls[1]['p_message_id'] == 'gmail-123'
    import hashlib
    assert calls[0]['p_sha256'] == hashlib.sha256(b'exact document bytes').hexdigest()
    assert calls[0]['p_version'] == 1
    assert send.call_args.kwargs['attachments'][0]['content'] == b'exact document bytes'
    assert send.call_args.kwargs['retry_errors'] is False


@pytest.mark.parametrize('response', [None, False, {}, {'id': ''}])
def test_no_receipt_does_not_mark_sent(delivery, response):
    invoke, calls, send, _ = delivery
    send.return_value = response
    with pytest.raises(RuntimeError, match='Do not resend'):
        invoke()
    assert [c['p_action'] for c in calls] == ['claim', 'uncertain']


def test_timeout_is_uncertain_and_not_retried(delivery):
    invoke, calls, send, _ = delivery
    send.side_effect = TimeoutError()
    with pytest.raises(RuntimeError, match='uncertain'):
        invoke()
    assert [c['p_action'] for c in calls] == ['claim', 'uncertain']
    assert send.call_count == 1


def test_http_rejection_is_failed(delivery):
    invoke, calls, send, _ = delivery
    send.side_effect = HttpError(SimpleNamespace(status=403, reason='Forbidden'), b'{}')
    with pytest.raises(RuntimeError, match='rejected'):
        invoke()
    assert [c['p_action'] for c in calls] == ['claim', 'failed']


def test_claim_failure_never_calls_gmail(delivery):
    invoke, _, send, client = delivery
    client.rpc.side_effect = RuntimeError('pending claim exists')
    with pytest.raises(RuntimeError, match='pending'):
        invoke()
    send.assert_not_called()


def test_save_failure_after_gmail_never_resends(delivery):
    invoke, _, send, client = delivery
    client.rpc.return_value = None
    original = client.rpc.side_effect
    def fail_completion(name, params):
        if params['p_action'] == 'accepted':
            raise TimeoutError()
        return original(name, params)
    client.rpc.side_effect = fail_completion
    with pytest.raises(RuntimeError, match='Gmail accepted.*gmail-123'):
        invoke()
    assert send.call_count == 1


def test_contract_transport_does_not_retry_503(monkeypatch):
    service = Mock()
    error = HttpError(SimpleNamespace(status=503, reason='Unavailable'), b'{}')
    service.users.return_value.messages.return_value.send.return_value.execute.side_effect = error
    monkeypatch.setattr(email_utils.time, 'sleep', lambda _: None)
    with pytest.raises(HttpError):
        email_utils._send_with_retry(service, 'encoded', retry_errors=False)
    assert service.users.return_value.messages.return_value.send.return_value.execute.call_count == 1


def test_existing_callers_keep_retry_behavior(monkeypatch):
    service = Mock()
    execute = service.users.return_value.messages.return_value.send.return_value.execute
    execute.side_effect = [HttpError(SimpleNamespace(status=503, reason='Unavailable'), b'{}'), {'id':'ok'}]
    monkeypatch.setattr(email_utils.time, 'sleep', lambda _: None)
    assert email_utils._send_with_retry(service, 'encoded') == {'id':'ok'}
    assert execute.call_count == 2


def test_gmail_client_is_fresh_for_every_send(monkeypatch):
    credentials = SimpleNamespace(valid=True, refresh_token='not-a-real-token')
    monkeypatch.setattr(email_utils, '_cfg', lambda name, default=None: '{"fake": true}' if name == 'GMAIL_TOKEN_JSON' else default)
    monkeypatch.setattr(email_utils.Credentials, 'from_authorized_user_info', lambda _: credentials)
    build = Mock(side_effect=[object(), object()])
    monkeypatch.setattr(email_utils, 'build', build)
    first = email_utils._gmail_service()
    second = email_utils._gmail_service()
    assert first is not second
    assert build.call_count == 2


def test_mail_transport_closes_without_masking_receipt(monkeypatch):
    service = Mock()
    service.close.side_effect = BrokenPipeError()
    monkeypatch.setattr(email_utils, '_gmail_service', lambda: service)
    send = Mock(return_value={'id': 'accepted'})
    monkeypatch.setattr(email_utils, '_send_with_retry', send)
    assert email_utils.gmail_send('subject', 'client@example.com', '<p>copy</p>', retry_errors=False) == {'id':'accepted'}
    assert send.call_count == 1
    service.close.assert_called_once()


def test_stale_transport_blocks_contract_before_claim_or_send(delivery, monkeypatch):
    invoke, calls, send, _ = delivery
    monkeypatch.delattr(email_utils, 'EMAIL_TRANSPORT_VERSION')
    with pytest.raises(RuntimeError, match='out of date'):
        invoke()
    assert calls == []
    send.assert_not_called()
