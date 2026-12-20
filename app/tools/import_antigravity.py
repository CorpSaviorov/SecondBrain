"""Import local Antigravity conversations into the running SecondBrain."""
import json
import sys
from pathlib import Path
from urllib.request import Request, urlopen

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'python'))
from antigravity_history import collect


def api(route, data=None):
    payload = json.dumps(data).encode() if data is not None else None
    with urlopen(Request('http://127.0.0.1:8877'+route, data=payload,
                         headers={'Content-Type':'application/json'}), timeout=90) as response:
        return json.load(response)


def main():
    roots = [str(Path.home()/'.gemini'/p) for p in ('antigravity','antigravity-cli','antigravity-ide')]
    packet = collect(roots,{})
    connector = next((c for c in api('/api/connectors')['connectors'] if c['id']=='antigravity'),None)
    if not packet['sources']:
        raise SystemExit('No complete Antigravity transcripts available.')
    if connector is None:
        api('/api/connectors',{'id':'antigravity','provider':'antigravity','name':'Antigravity',
                               'driver':'push','enabled':True,
                               'config':{'format':'antigravity-transcript','roots':roots,'quiet_seconds':3}})
    elif connector['provider'] != 'antigravity' or not connector['enabled']:
        raise SystemExit('Antigravity connector is disabled or has a different provider.')
    changed = skipped = messages = 0
    for record in packet['sources']:
        reply = api('/api/ingest',{'account':'personal','connector_id':'antigravity',
                                  'transport':'direct-antigravity-transcript','data':record})
        item, = reply['results']
        if item['id'] != 'antigravity:'+record['external_id'] or item.get('pending'):
            raise RuntimeError('Unexpected import receipt')
        changed += bool(item['changed'])
        skipped += bool(item.get('skipped'))
        messages += len(record['messages'])
    print(f"Sessions: {len(packet['sources'])}; visible turns: {messages}; changed: {changed}; skipped: {skipped}; deferred: {packet['deferred']}; errors: {len(packet['errors'])}.")
    if packet['errors']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
