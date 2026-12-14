// Run with PRS_PGLITE_MODULE pointing to an installed @electric-sql/pglite module.
// Isolated PostgreSQL fixture only; never contacts Supabase or Gmail.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {PGlite} = await import(process.env.PRS_PGLITE_MODULE);
const db = new PGlite();
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.gigs_private(gig_id uuid PRIMARY KEY, contract_version integer,
contract_status text DEFAULT 'draft', contract_sent_at timestamptz,
contract_last_sent_at timestamptz, contract_signed_at date);
CREATE TABLE public.email_audit(id bigserial PRIMARY KEY, kind text, gig_id uuid,
recipient_email text, token text, status text, ts timestamptz, detail jsonb);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;`);
await db.exec(readFileSync('migrations/003_contract_delivery_state.sql','utf8'));
const gig='00000000-0000-4000-8000-000000000001';
const hash='a'.repeat(64);
async function reset(){await db.exec(`TRUNCATE email_audit, gigs_private;
INSERT INTO gigs_private(gig_id,contract_version) VALUES('${gig}',1);`);}
async function action(a,id=null){return (await db.query(
'SELECT public.contract_delivery_state($1,$2,$3,$4,$5,$6,$7) AS result',
[a,gig,'client@example.com',1,hash,'contract.docx',id])).rows[0].result;}
await reset();
await action('claim');
await assert.rejects(action('claim'),/already recorded/);
assert.equal((await db.query('SELECT contract_sent_at FROM gigs_private')).rows[0].contract_sent_at,null);
await assert.rejects(action('accepted'),/message ID/);
await action('accepted','gmail-123');
let row=(await db.query('SELECT * FROM gigs_private')).rows[0];
assert.equal(row.contract_status,'sent');assert.ok(row.contract_sent_at);assert.ok(row.contract_last_sent_at);
const firstSent=row.contract_sent_at;
await action('accepted','gmail-123');
assert.equal((await db.query('SELECT contract_sent_at FROM gigs_private')).rows[0].contract_sent_at.getTime(),firstSent.getTime());
await assert.rejects(action('claim'),/already recorded/);
await assert.rejects(action('accepted','other'),/different Gmail receipt/);
assert.equal((await db.query('SELECT detail FROM email_audit')).rows[0].detail.gmail_message_id,'gmail-123');
await reset(); await action('claim'); await action('uncertain');
await assert.rejects(action('claim'),/already recorded/);
assert.equal((await db.query('SELECT contract_sent_at FROM gigs_private')).rows[0].contract_sent_at,null);
await action('accepted','reconciled-id'); // An independently verified receipt can be reconciled without sending.
await reset(); await action('claim'); await action('failed'); await action('claim');
await action('accepted','after-rejection');
await reset(); await db.exec(`INSERT INTO email_audit(kind,gig_id,recipient_email,token,status,detail)
VALUES('contract_email','${gig}','client@example.com','legacy','sent','{}');`);
await assert.rejects(action('claim'),/Legacy/);
await reset(); await action('claim'); await db.exec(`UPDATE gigs_private SET contract_version=2`);
await assert.rejects(action('accepted','wrong-version'),/version changed/);
await reset(); await action('claim'); await action('accepted','version-1');
await db.exec(`UPDATE gigs_private SET contract_version=2`);
await db.query('SELECT public.contract_delivery_state($1,$2,$3,$4,$5,$6,$7)',
['claim',gig,'client@example.com',2,hash,'revised.docx',null]);
await db.query('SELECT public.contract_delivery_state($1,$2,$3,$4,$5,$6,$7)',
['accepted',gig,'client@example.com',2,hash,'revised.docx','version-2']);
assert.equal((await db.query('SELECT count(*)::integer AS n FROM email_audit')).rows[0].n,2);
await reset(); await db.exec(`UPDATE gigs_private SET contract_status='signed', contract_signed_at='2026-12-01'`);
await action('claim'); await action('accepted','signed-copy');
assert.equal((await db.query('SELECT contract_status FROM gigs_private')).rows[0].contract_status,'signed');
await db.exec('SET ROLE authenticated');
await assert.rejects(action('claim'),/permission denied/);
await db.exec('RESET ROLE');
console.log('Contract delivery SQL scenarios passed (isolated PostgreSQL).');
await db.close();
