import crypto from 'node:crypto';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { env, ROOT } from '../config.ts';
import { decide, getApproval, listApprovals } from '../approvals/queue.ts';
import { getAgent, getTeamYaml, LEAD_ID, listAgents, saveTeamYaml, teamRules } from '../core/agentsConfig.ts';
import { logAction, recentActions } from '../core/audit.ts';
import { budgetDecision, budgetStatus, costReport, imageBudgetStatus } from '../core/costs.ts';
import { bus, emit } from '../core/events.ts';
import { isStopped, resumeAll, stopAll } from '../core/killSwitch.ts';
import { isMock } from '../core/llm.ts';
import { memoryForUi } from '../core/memory.ts';
import { createTask, currentTurn, listTasks, listTurns, runTurn } from '../core/orchestrator.ts';
import { safeReadBytes, safeReadFile } from '../security/pathGuard.ts';
import { listImages } from '../images/router.ts';
import { imageMock } from '../images/providers.ts';
import { listWorkspace } from '../tools/files.ts';
import { toolCatalog, toolNames } from '../tools/index.ts';
import { telegramEnabled } from '../notify/telegram.ts';

export const isLoopback = (h: string) => ['127.0.0.1', 'localhost', '::1'].includes(h);

const sessions = new Set<string>();
const sha = (s: string) => crypto.createHash('sha256').update(s).digest();
let failedLogins = 0;

function authed(req: FastifyRequest): boolean {
  if (!env.panelPassword) return true; // dozwolone tylko przy HOST=127.0.0.1 (sprawdzane przy starcie)
  const tok = req.cookies?.aic_session;
  return !!tok && sessions.has(tok);
}

/** Uruchamia turę w tle (odpowiedź HTTP nie czeka na koniec pracy agentów). */
export function startTurnInBackground(trigger: 'manual' | 'telegram' | 'auto' | 'schedule'): string {
  if (isStopped()) return 'Aktywne awaryjne zatrzymanie — najpierw wznów pracę.';
  if (currentTurn()) return `Tura #${currentTurn()} już trwa.`;
  runTurn(trigger)
    .then((r) => { if (r.skipped) logAction({ type: 'system', summary: r.reason ?? 'Tura pominięta' }); emit({ type: 'state' }); })
    .catch((e) => logAction({ type: 'error', summary: `Tura: ${e?.message ?? e}` }));
  return 'Tura uruchomiona.';
}

export function stateSnapshot() {
  return {
    mode: isMock() ? 'mock' : 'real',
    stopped: isStopped(),
    turnRunning: currentTurn(),
    budget: budgetStatus(),
    imageBudget: imageBudgetStatus(),
    imageMode: imageMock() ? 'mock' : 'real',
    pendingApprovals: listApprovals('pending').length,
    telegram: telegramEnabled(),
    lead: LEAD_ID,
    agents: listAgents().map((a) => ({ id: a.id, name: a.name, role: a.role, avatar: a.avatar, color: a.color, enabled: a.enabled, model: a.model })),
  };
}

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });
  await app.register(fastifyCookie);
  await app.register(fastifyStatic, { root: path.join(ROOT, 'web'), prefix: '/' });

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.headers['x-ai-city'] !== '1') return reply.code(403).send({ error: 'Brak nagłówka CSRF' });
    if (req.url.startsWith('/api/login')) return;
    if (!authed(req)) return reply.code(401).send({ error: 'Zaloguj się' });
  });

  app.setErrorHandler((err: any, _req, reply) => {
    reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 400).send({ error: err.message });
  });

  app.post<{ Body: { password?: string } }>('/api/login', async (req, reply) => {
    if (!env.panelPassword) return { ok: true };
    await new Promise((r) => setTimeout(r, Math.min(failedLogins, 10) * 500)); // spowalnianie zgadywania
    const ok = crypto.timingSafeEqual(sha(req.body?.password ?? ''), sha(env.panelPassword));
    if (!ok) { failedLogins++; return reply.code(401).send({ error: 'Złe hasło' }); }
    failedLogins = 0;
    const tok = crypto.randomBytes(32).toString('hex');
    sessions.add(tok);
    reply.setCookie('aic_session', tok, { httpOnly: true, sameSite: 'strict', path: '/', secure: false });
    return { ok: true };
  });

  app.get('/api/state', async () => stateSnapshot());

  // ── Polecenia i tury ──
  app.get('/api/tasks', async () => listTasks());
  app.post<{ Body: { text: string; priority?: string } }>('/api/tasks', async (req) => {
    const p = req.body?.priority;
    return createTask(String(req.body?.text ?? ''), 'panel', p === 'wysoki' || p === 'niski' ? p : 'normalny');
  });
  app.get('/api/turns', async () => listTurns());
  app.post('/api/turn', async () => ({ message: startTurnInBackground('manual') }));

  // ── Budżet: decyzja po przekroczeniu (to samo co przyciski na Telegramie) ──
  app.post<{ Params: { decision: string } }>('/api/budget/:decision', async (req, reply) => {
    const d = req.params.decision;
    if (d !== 'raise' && d !== 'keep') return reply.code(400).send({ error: 'Nieznana decyzja' });
    return { message: budgetDecision(d, 'panel') };
  });

  // ── Awaryjne zatrzymanie ──
  app.post('/api/stop', async () => { stopAll('przycisk w panelu', 'panel'); return { ok: true }; });
  app.post('/api/resume', async () => { resumeAll('panel'); return { ok: true }; });

  // ── Zatwierdzenia ──
  app.get<{ Querystring: { status?: string } }>('/api/approvals', async (req) => listApprovals(req.query.status || undefined));
  app.post<{ Params: { id: string; decision: string } }>('/api/approvals/:id/:decision', async (req) => {
    const d = req.params.decision;
    if (d !== 'approve' && d !== 'reject') throw new Error('Nieznana decyzja');
    const id = Number(req.params.id);
    if (!getApproval(id)) throw new Error(`Nie ma wniosku #${id}`);
    return decide(id, d, 'panel');
  });

  // ── Feed / log ──
  app.get<{ Querystring: { limit?: string; agent?: string } }>('/api/feed', async (req) =>
    recentActions({ limit: Number(req.query.limit ?? 150), agentId: req.query.agent || undefined }));

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (ev: unknown) => reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    send({ type: 'hello' });
    bus.on('ui', send);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20000);
    req.raw.on('close', () => { clearInterval(ping); bus.off('ui', send); });
  });

  // ── Pliki workspace (tylko odczyt z panelu) ──
  app.get<{ Querystring: { dir?: string } }>('/api/files', async (req) => listWorkspace(req.query.dir ?? '', true, 1000));
  app.get<{ Querystring: { path: string } }>('/api/files/content', async (req) => safeReadFile(env.workspaceDir, String(req.query.path ?? ''), 500_000));

  // Podgląd obrazów z workspace (tylko obrazy; SVG bez możliwości uruchamiania skryptów)
  const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml' };
  app.get<{ Querystring: { path: string } }>('/api/files/raw', async (req, reply) => {
    const p = String(req.query.path ?? '');
    const mime = MIME[p.split('.').pop()?.toLowerCase() ?? ''];
    if (!mime) return reply.code(415).send({ error: 'Podgląd tylko dla obrazów' });
    const buf = safeReadBytes(env.workspaceDir, p, 30_000_000);
    reply.header('content-type', mime).header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600');
    return reply.send(buf);
  });

  // ── Galeria ──
  app.get('/api/images', async () => listImages(300));

  // ── Agenci ──
  app.get('/api/agents', async () => listAgents());
  app.get('/api/tools', async () => toolCatalog());
  app.get<{ Params: { id: string } }>('/api/agents/:id', async (req) => {
    const a = getAgent(req.params.id);
    return { config: a, memory: memoryForUi(a.id), actions: recentActions({ agentId: a.id, limit: 40 }) };
  });
  // Cały zespół: config/agents.yaml (zasady globalne + agenci) — edycja z panelu, z walidacją i kopią poprzedniej wersji
  app.get('/api/team', async () => ({ yaml: getTeamYaml(), rules: teamRules(), agents: listAgents() }));
  app.put<{ Body: { yaml: string } }>('/api/team', async (req) => {
    const team = saveTeamYaml(String(req.body?.yaml ?? ''), toolNames());
    logAction({ type: 'config', summary: `Zmieniono config/agents.yaml (panel): ${team.agents.length} agentów` });
    emit({ type: 'state' });
    return { ok: true, agents: team.agents.length };
  });

  // ── Koszty ──
  app.get('/api/costs', async () => costReport());

  return app;
}
