#!/usr/bin/env node
// Fake ZeptoMail (HTTPS) + mailbox UI for testing the web editor's email notifications locally.
//
//   node scripts/fake-github/mail.js --port 4011 --cert <cert.pem> --key <key.pem> --token <token>
//
// The web editor's real send path (`zeptomail` SDK, src/lib/server/email.ts) is pointed at it with
// ZEPTOMAIL_API_URL=localhost:<port>/v1.1/email and NODE_EXTRA_CA_CERTS=<cert.pem>. The SDK always
// prefixes `https://`, hence TLS with a throwaway self-signed certificate (dev.mjs creates one).
//
//   POST /v1.1/email                 ZeptoMail "send mail" (checks token and payload shape)
//   GET  /__mail                     mailbox UI          GET /__mail/:id         HTML body, full page
//   GET  /__mail/:id/text            plain-text part     GET /__mail/:id/raw     the request as sent
//   GET  /__control/mail             all messages (JSON) POST /__control/mail/clear
//   POST /__control/mail/fail        {status, count, delayMs, body:'json'|'html'} inject failures
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';

const args = Object.fromEntries(
	process.argv.slice(2).reduce((acc, a, i, all) => {
		if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
		return acc;
	}, [])
);
const PORT = Number(args.port || 4011);
const TOKEN = args.token || process.env.FAKE_MAIL_TOKEN || 'fake-zeptomail-token';
const BASE = `https://localhost:${PORT}`;

let messages = []; // accepted mails
let attempts = []; // every POST /v1.1/email, accepted or not
let failPlan = null; // { status, count, delayMs, body }
let nextId = 1;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const reqId = () => crypto.randomBytes(12).toString('hex');
const log = (...a) => console.log('[fake-mail]', new Date().toISOString().slice(11, 19), ...a);

function zeptoError(status, code, message, target) {
	return [status, { error: { code: status === 401 ? 'TM_102' : 'TM_3201', details: [{ code, message, target: target || '' }], message, request_id: reqId() } }];
}

/** Validate a ZeptoMail send-mail payload the way the real API does (the parts the editor uses). */
function validate(auth, b) {
	if (!auth || !/^Zoho-enczapikey\s+/.test(auth)) return zeptoError(401, 'SERR_157', 'Invalid API Token found', 'Authorization');
	if (auth.replace(/^Zoho-enczapikey\s+/, '') !== TOKEN) return zeptoError(401, 'SERR_157', 'Invalid API Token found', 'Authorization');
	if (!b || typeof b !== 'object') return zeptoError(400, 'GE_102', 'Invalid JSON');
	if (!b.from?.address) return zeptoError(400, 'SERR_101', 'Mandatory field from.address is missing', 'from');
	if (!Array.isArray(b.to) || b.to.length === 0) return zeptoError(400, 'SERR_101', 'Mandatory field to is missing', 'to');
	for (const t of b.to) {
		const a = t?.email_address?.address;
		if (!a || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)) return zeptoError(400, 'SERR_114', `Invalid email address ${a ?? '(none)'}`, 'to');
	}
	if (!b.subject) return zeptoError(400, 'SERR_101', 'Mandatory field subject is missing', 'subject');
	if (!b.htmlbody && !b.textbody) return zeptoError(400, 'SERR_101', 'Either htmlbody or textbody is required', 'htmlbody');
	return null;
}

const readBody = (req) =>
	new Promise((res) => {
		let s = '';
		req.on('data', (d) => (s += d));
		req.on('end', () => res(s));
	});

function send(res, status, out, type) {
	const isStr = typeof out === 'string';
	res.writeHead(status, { 'content-type': type || (isStr ? 'text/html; charset=utf-8' : 'application/json'), 'access-control-allow-origin': '*' });
	res.end(isStr ? out : JSON.stringify(out, null, 1));
}

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · fake mail</title>
<style>body{font:14px system-ui,sans-serif;margin:0;color:#1f2328}header{background:#24292f;color:#fff;padding:10px 16px;display:flex;gap:16px;align-items:center}header a{color:#fff;text-decoration:none;font-weight:600}
main{padding:16px;max-width:1200px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d0d7de;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f6f8fa}
.muted{color:#656d76}.bad{color:#cf222e;font-weight:600}.ok{color:#1a7f37;font-weight:600}pre{white-space:pre-wrap;background:#f6f8fa;padding:12px;border-radius:6px}button{padding:4px 10px}</style></head>
<body><header><a href="/__mail">📬 fake ZeptoMail</a><span class="muted" style="color:#aaa">${esc(BASE)}</span><span style="flex:1"></span>
<button onclick="fetch('/__control/mail/clear',{method:'POST'}).then(()=>location.reload())">Clear</button></header><main>${body}</main></body></html>`;

function renderList() {
	const rows = [...messages]
		.reverse()
		.map(
			(m) => `<tr data-id="${m.id}"><td>#${m.id}</td><td class="muted">${esc(m.at)}</td><td>${esc(m.to.join(', '))}</td><td><a href="/__mail/${m.id}">${esc(m.subject)}</a></td>
<td>${m.pr ? `PR #${m.pr}` : ''}</td><td><a href="/__mail/${m.id}">html</a> · <a href="/__mail/${m.id}/text">text</a> · <a href="/__mail/${m.id}/raw">raw</a></td></tr>`
		)
		.join('');
	const att = [...attempts]
		.reverse()
		.map((a) => `<tr><td class="muted">${esc(a.at)}</td><td class="${a.status < 300 ? 'ok' : 'bad'}">${a.status}</td><td>${esc(a.to)}</td><td>${esc(a.subject)}</td><td class="muted">${esc(a.note || '')}</td></tr>`)
		.join('');
	return page(
		'Mailbox',
		`<h2>Delivered (${messages.length})</h2><table><tr><th>id</th><th>at</th><th>to</th><th>subject</th><th>PR</th><th></th></tr>${rows || '<tr><td colspan=6 class="muted">No mail</td></tr>'}</table>
<h2>Send attempts (${attempts.length})</h2>${failPlan ? `<p class="bad">Failure injection active: ${esc(JSON.stringify(failPlan))}</p>` : ''}
<table><tr><th>at</th><th>status</th><th>to</th><th>subject</th><th>note</th></tr>${att || '<tr><td colspan=5 class="muted">None</td></tr>'}</table>`
	);
}

const server = https.createServer({ cert: fs.readFileSync(args.cert), key: fs.readFileSync(args.key) }, async (req, res) => {
	const url = new URL(req.url, BASE);
	const p = url.pathname;
	try {
		if (req.method === 'POST' && p === '/v1.1/email') {
			const raw = await readBody(req);
			let b = null;
			try {
				b = JSON.parse(raw);
			} catch {}
			const to = (b?.to || []).map((t) => t?.email_address?.address).join(', ');
			const attempt = { at: new Date().toISOString(), to, subject: b?.subject || '', status: 0 };
			attempts.push(attempt);
			if (failPlan && failPlan.count > 0) {
				failPlan.count--;
				const plan = failPlan;
				if (failPlan.count <= 0) failPlan = null;
				if (plan.delayMs) await new Promise((r) => setTimeout(r, plan.delayMs));
				attempt.status = plan.status;
				attempt.note = `injected failure (${plan.body || 'json'} body${plan.delayMs ? `, ${plan.delayMs} ms delay` : ''})`;
				log(`INJECTED ${plan.status} for ${to}: ${attempt.subject}`);
				if (plan.status < 300) {
					// a slow success
				} else if (plan.body === 'html') return send(res, plan.status, '<html><body><h1>502 Bad Gateway</h1></body></html>');
				else return send(res, ...zeptoError(plan.status, 'SERR_500', 'Injected failure'));
			}
			const err = validate(req.headers.authorization, b);
			if (err) {
				attempt.status = err[0];
				attempt.note = err[1].error.message;
				log(`REJECTED ${err[0]} ${err[1].error.message}`);
				return send(res, ...err);
			}
			const m = {
				id: nextId++,
				at: attempt.at,
				from: b.from,
				to: b.to.map((t) => t.email_address.address),
				subject: b.subject,
				html: b.htmlbody || '',
				text: b.textbody || '',
				pr: Number((b.subject.match(/#(\d+)/) || [])[1]) || null,
				request: { headers: { authorization: req.headers.authorization.replace(/(\S{6})\S+$/, '$1…') }, body: b }
			};
			messages.push(m);
			attempt.status = 201;
			log(`DELIVERED #${m.id} to ${m.to.join(', ')}: ${m.subject}`);
			return send(res, 201, { data: [{ code: 'EM_104', additional_info: [], message: 'Email request received' }], message: 'OK', request_id: reqId(), object: 'email' });
		}
		if (req.method === 'GET' && (p === '/__mail' || p === '/')) return send(res, 200, renderList());
		let m;
		if (req.method === 'GET' && (m = p.match(/^\/__mail\/(\d+)(?:\/(text|raw))?$/))) {
			const msg = messages.find((x) => x.id === Number(m[1]));
			if (!msg) return send(res, 404, page('Not found', '<p>No such message</p>'));
			if (m[2] === 'text') return send(res, 200, msg.text, 'text/plain; charset=utf-8');
			if (m[2] === 'raw') return send(res, 200, msg.request);
			// The HTML body as the recipient's mail client would show it, with a thin header.
			const head = `<div style="font:13px system-ui,sans-serif;background:#f6f8fa;border-bottom:1px solid #d0d7de;padding:8px 12px;color:#1f2328">
<b>From:</b> ${esc(msg.from.name)} &lt;${esc(msg.from.address)}&gt; · <b>To:</b> ${esc(msg.to.join(', '))}<br><b>Subject:</b> ${esc(msg.subject)}</div>`;
			return send(res, 200, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">${head}${msg.html}</body></html>`);
		}
		if (req.method === 'GET' && p === '/__control/mail') return send(res, 200, { messages, attempts, failPlan });
		if (req.method === 'POST' && p === '/__control/mail/clear') {
			messages = [];
			attempts = [];
			failPlan = null;
			return send(res, 200, { ok: true });
		}
		if (req.method === 'POST' && p === '/__control/mail/fail') {
			const b = JSON.parse((await readBody(req)) || '{}');
			failPlan = b.status ? { status: Number(b.status), count: Number(b.count ?? 1), delayMs: Number(b.delayMs || 0), body: b.body || 'json' } : null;
			return send(res, 200, { failPlan });
		}
		send(res, 404, { message: `fake-mail: no route for ${req.method} ${p}` });
	} catch (e) {
		console.error(e);
		send(res, 500, { message: String(e) });
	}
});

server.listen(PORT, () => log(`listening on ${BASE} (mailbox ${BASE}/__mail)`));
