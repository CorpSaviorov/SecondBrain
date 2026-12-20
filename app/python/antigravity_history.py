"""Read visible Antigravity conversation turns from the application's full JSONL export."""
import json
import re
import time
from pathlib import Path
from uuid import UUID


def project(path, session_id):
    messages = []
    seen = set()
    with path.open(encoding='utf-8-sig') as lines:
        for line in lines:
            if not line.strip():
                continue
            step = json.loads(line)
            kind = (step.get('type'), step.get('source'))
            if kind not in {('USER_INPUT', 'USER_EXPLICIT'), ('PLANNER_RESPONSE', 'MODEL')}:
                continue
            text = step.get('content')
            if step.get('status') != 'DONE' or not text:
                continue
            if not isinstance(text, str) or 'content' in (step.get('truncated_fields') or []):
                raise ValueError('Incomplete visible content')
            role = 'user' if kind[0] == 'USER_INPUT' else 'assistant'
            if role == 'user':
                match = re.match(r'^\s*<USER_REQUEST>([\s\S]*?)</USER_REQUEST>(?=\s*(?:<ADDITIONAL_METADATA>|$))', text)
                if match is None:
                    raise ValueError('Unrecognized user message envelope')
                text = match[1].strip()
            if not text.strip():
                continue
            index = step['step_index']
            if not isinstance(index,int) or index < 0 or index in seen:
                raise ValueError('Invalid visible step identity')
            seen.add(index)
            messages.append({'id':str(index), 'role':role, 'text':text, 'time':step['created_at']})
    if not messages:
        return None
    messages.sort(key=lambda m:int(m['id']))
    first = next((m['text'] for m in messages if m['role']=='user'), '')
    title = ' '.join(first.split())[:100] or 'Antigravity'
    body = '\n\n'.join('## '+m['role']+' · '+m['id']+'\nДата: '+m['time']+'\n'+m['text'] for m in messages)
    return {'schema':'secondbrain-source-v1','provider':'antigravity','external_id':session_id,
            'account':'personal','kind':'chat','title':title,'source_path':str(path),
            'messages':messages,'body':body,'coverage':{'saved_text':True,'visible_turns_only':True}}


def collect(roots, previous, quiet_seconds=3):
    packet = {'sources':[], 'deferred':0, 'errors':[], 'checkpoint':dict(previous)}
    by_id = {}
    for root in map(Path, roots):
        sessions = {p.stem for p in (root/'conversations').glob('*.db')}
        for path in (root/'brain').glob('*/.system_generated/logs/transcript_full.jsonl'):
            sessions.add(path.parents[2].name)
        for session in sorted(sessions):
            try:
                if str(UUID(session)) != session:
                    continue
                path = root/'brain'/session/'.system_generated/logs/transcript_full.jsonl'
                if not path.resolve().is_relative_to(root.resolve()) or path.is_symlink():
                    raise ValueError('Path outside the configured profile')
                by_id.setdefault(session, []).append(path)
            except ValueError as error:
                packet['errors'].append({'file':session,'error':str(error)})
    for session, paths in by_id.items():
        try:
            if any(not p.is_file() for p in paths):
                packet['deferred'] += 1
                continue
            def signatures():
                result = {}
                for p in paths:
                    stat = p.stat()
                    result[str(p)] = [str(stat.st_mtime_ns),str(stat.st_size)]
                return result
            before = signatures()
            if previous.get(session) == before:
                continue
            if any(time.time_ns()-int(sig[0]) < quiet_seconds*1e9 for sig in before.values()):
                packet['deferred'] += 1
                continue
            records = [project(p,session) for p in paths]
            if before != signatures():
                packet['deferred'] += 1
                continue
            if any(not r for r in records):
                packet['deferred'] += 1
                continue
            if any(r['messages'] != records[0]['messages'] for r in records[1:]):
                raise ValueError('Two profiles contain conflicting histories for one session')
            packet['sources'].append(records[0])
            packet['checkpoint'][session] = before
        except (OSError,ValueError,TypeError,KeyError) as error:
            packet['errors'].append({'file':session,'error':type(error).__name__})
    return packet
