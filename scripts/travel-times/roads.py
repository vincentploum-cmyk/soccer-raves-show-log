# Step 1 of travel times: save NYC's drivable roads from Overture Maps as JSON lines.
# Usage: python3 roads.py OUT.jsonl [RELEASE]   (needs pyarrow)
import json, os, struct, sys
import pyarrow.compute as pc, pyarrow.dataset as ds, pyarrow.fs as fs

out = sys.argv[1]
release = sys.argv[2] if len(sys.argv) > 2 else '2026-12-16.0'
W, S, E, N = -74.26, 40.49, -73.69, 40.93
DRIVABLE = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified']
proxy = {'proxy_options': os.environ['HTTPS_PROXY']} if os.environ.get('HTTPS_PROXY') else {}
if os.environ.get('SSL_CERT_FILE'): proxy['tls_ca_file_path'] = os.environ['SSL_CERT_FILE']
s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', **proxy)
data = ds.dataset(f'overturemaps-us-west-2/release/{release}/theme=transportation/type=segment', filesystem=s3, format='parquet')
f = pc.field('class').isin(DRIVABLE)
for a in [pc.field('bbox', 'xmin') < E, pc.field('bbox', 'xmax') > W, pc.field('bbox', 'ymin') < N, pc.field('bbox', 'ymax') > S]: f &= a
table = data.to_table(columns=['geometry', 'class', 'connectors', 'access_restrictions'], filter=f)
with open(out, 'w') as o:
    for r in table.to_pylist():
        g = r['geometry']
        n = struct.unpack_from('<I', g, 5)[0]
        line = struct.unpack_from(f'<{n*2}d', g, 9)
        # One-way streets are stored as "driving backward is denied" (or forward), with no other condition.
        denied = set()
        for a in r['access_restrictions'] or []:
            w = a.get('when') or {}
            if a['access_type'] != 'denied': continue
            if any(w.get(k) for k in ('during', 'using', 'recognized', 'mode', 'vehicle')): continue
            denied |= {w['heading']} if w.get('heading') else {'forward', 'backward'}
        o.write(json.dumps([r['class'], [round(v, 6) for v in line], [[c['connector_id'], c['at']] for c in r['connectors'] or []],
                            'forward' not in denied, 'backward' not in denied]) + '\n')
print(table.num_rows, 'roads')
