"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../src/app");
const { MemoryStore } = require("../src/store");

async function setup(t, options = {}) {
  let clock = 1_700_000_000_000;
  const store = new MemoryStore();
  await store.init();
  const server = createApp({
    store,
    env: {
      ALLOWED_ORIGINS: "https://domfelipe96.github.io",
      ...(options.env || {}),
    },
    now: () => clock,
    crashMultiplierForTest: options.crashMultiplierForTest || (() => 3),
    fetchImpl: options.fetchImpl,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { method = "GET", body, token, headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  return { call, store, advance: (ms) => { clock += ms; } };
}

async function register(call, nickname, email) {
  return call("/api/register", {
    method: "POST",
    body: { nickname, email, password: "senha-de-teste-123" },
  });
}

test("cadastro, login certo e errado, duplicidade de e-mail e apelido", async (t) => {
  const { call } = await setup(t);
  const created = await register(call, "Felipe Teste", "felipe@teste.local");
  assert.equal(created.status, 201);
  assert.ok(created.data.token);
  assert.equal(created.data.me.nickname, "Felipe Teste");

  const duplicateEmail = await register(call, "Outro Nome", "felipe@teste.local");
  assert.equal(duplicateEmail.status, 409);
  const duplicateNickname = await register(call, "felipe teste", "outro@teste.local");
  assert.equal(duplicateNickname.status, 409);

  const wrong = await call("/api/login", {
    method: "POST",
    body: { email: "felipe@teste.local", password: "senha-errada-123" },
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.error, "invalid_credentials");

  const right = await call("/api/login", {
    method: "POST",
    body: { email: "felipe@teste.local", password: "senha-de-teste-123" },
  });
  assert.equal(right.status, 200);
  assert.ok(right.data.token);
});

test("somente logado joga; pulo antes da queda garante pontos e entra no ranking", async (t) => {
  const { call, advance } = await setup(t, { crashMultiplierForTest: () => 4 });
  const anonymous = await call("/api/rounds/start", { method: "POST", body: {} });
  assert.equal(anonymous.status, 401);

  const created = await register(call, "Piloto Um", "piloto@teste.local");
  const token = created.data.token;
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(started.status, 201);
  assert.equal(started.data.crashMultiplier, undefined);

  advance(2000); // voo lento igual ao espaço: exp(0,18) ~= 1,20x
  const jumped = await call("/api/rounds/jump", {
    method: "POST",
    body: { roundId: started.data.roundId },
    token,
  });
  assert.equal(jumped.status, 200);
  assert.equal(jumped.data.crashed, false);
  assert.ok(jumped.data.round.points >= 115 && jumped.data.round.points <= 125);
  assert.equal(jumped.data.me.bestPoints, jumped.data.round.points);
  const stateAfterJump = await call("/api/state", { token });
  assert.equal(stateAfterJump.data.ranking[0].nickname, "Piloto Um");
  assert.equal(stateAfterJump.data.history.length, 1);

  // Regressão: consulta de queda atrasada não pode transformar salto em queda.
  advance(60_000);
  const lateState = await call(`/api/rounds/state?roundId=${started.data.roundId}`, { token });
  assert.equal(lateState.data.status, "jumped");
  assert.equal(lateState.data.round.points, jumped.data.round.points);
  assert.equal(lateState.data.me.roundsPlayed, 1);
  assert.equal(lateState.data.me.bestPoints, jumped.data.round.points);
});

test("pulo depois da queda vale 0 e mantém o recorde", async (t) => {
  const { call, advance } = await setup(t, { crashMultiplierForTest: () => 1.2 });
  const created = await register(call, "Piloto Dois", "dois@teste.local");
  const token = created.data.token;
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token });
  advance(60_000);
  const jumped = await call("/api/rounds/jump", {
    method: "POST",
    body: { roundId: started.data.roundId },
    token,
  });
  assert.equal(jumped.data.crashed, true);
  assert.equal(jumped.data.round.points, 0);
  assert.equal(jumped.data.me.bestPoints, 0);
});

test("salto apertado antes da queda conta mesmo chegando depois pela rede", async (t) => {
  const { call, advance } = await setup(t, { crashMultiplierForTest: () => 1.2 });
  const created = await register(call, "Piloto Rede", "rede@teste.local");
  const token = created.data.token;
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token });
  advance(2500); // servidor já passou da queda (1,2x no voo lento)
  const jumped = await call("/api/rounds/jump", {
    method: "POST",
    body: { roundId: started.data.roundId, pressedElapsedMs: 1400 },
    token,
  });
  assert.equal(jumped.data.crashed, false);
  assert.ok(jumped.data.round.points >= 110);
});

test("site oficial sem gestor: rotas de gestão não existem", async (t) => {
  const { call } = await setup(t);
  const owner = await register(call, "Felipe Jogador", "gestao@exemplo.test");
  assert.equal(owner.data.me.role, "player");
  for (const [path, method] of [
    ["/api/manager/overview", "GET"],
    ["/api/manager/activate", "POST"],
    ["/api/manager/settings", "POST"],
    ["/api/manager/reset-ranking", "POST"],
  ]) {
    const denied = await call(path, { method, body: method === "POST" ? {} : undefined, token: owner.data.token });
    assert.equal(denied.status, 404, path);
  }
});

test("recuperação sem Brevo reporta indisponível e código inválido é recusado", async (t) => {
  const unavailable = await setup(t);
  await register(unavailable.call, "Sem Email", "sem@teste.local");
  const request = await unavailable.call("/api/password-reset/request", {
    method: "POST",
    body: { email: "sem@teste.local" },
  });
  assert.equal(request.status, 503);
  assert.equal(request.data.error, "recovery_unavailable");

  let sentBody = null;
  const withBrevo = await setup(t, {
    env: {
      FREEAVIATOR_BREVO_API_KEY: "chave-de-teste",
      FREEAVIATOR_BREVO_SENDER_EMAIL: "remetente@teste.local",
    },
    fetchImpl: async (url, options) => {
      sentBody = JSON.parse(options.body);
      return { ok: true };
    },
  });
  await register(withBrevo.call, "Com Email", "com@teste.local");
  const sent = await withBrevo.call("/api/password-reset/request", {
    method: "POST",
    body: { email: "com@teste.local" },
  });
  assert.equal(sent.status, 200);
  const code = sentBody.textContent.match(/\b(\d{6})\b/)[1];
  const invalid = await withBrevo.call("/api/password-reset/confirm", {
    method: "POST",
    body: { email: "com@teste.local", code: code === "000000" ? "111111" : "000000", password: "nova-senha-123" },
  });
  assert.equal(invalid.status, 400);
  const valid = await withBrevo.call("/api/password-reset/confirm", {
    method: "POST",
    body: { email: "com@teste.local", code, password: "nova-senha-123" },
  });
  assert.equal(valid.status, 200);
  const login = await withBrevo.call("/api/login", {
    method: "POST",
    body: { email: "com@teste.local", password: "nova-senha-123" },
  });
  assert.equal(login.status, 200);
});

test("ranking entre amigos por estrela", async (t) => {
  const { call } = await setup(t);
  const first = await register(call, "Amigo Um", "um@teste.local");
  await register(call, "Amigo Dois", "dois2@teste.local");
  const toggled = await call("/api/friends/toggle", {
    method: "POST",
    body: { nickname: "Amigo Dois" },
    token: first.data.token,
  });
  assert.equal(toggled.status, 200);
  const friend = toggled.data.ranking.find((item) => item.nickname === "Amigo Dois");
  assert.equal(friend.isFriend, true);
});

test("ponte interna sem segredo configurado responde 404", async (t) => {
  const { call } = await setup(t);
  for (const [path, method] of [
    ["/api/internal/management", "GET"],
    ["/api/internal/settings", "POST"],
    ["/api/internal/reset-ranking", "POST"],
    ["/api/internal/import-account", "POST"],
  ]) {
    const denied = await call(path, { method, body: method === "POST" ? {} : undefined });
    assert.equal(denied.status, 404, path);
  }
});

test("ponte interna com segredo: gestão só no espaço, configurações e zerar ranking", async (t) => {
  const secret = "segredo-de-teste-da-ponte-1234567890";
  const { call } = await setup(t, { env: { FREEAVIATOR_SPACE_BRIDGE_SECRET: secret } });
  const bridge = { "x-freeaviator-bridge": secret };

  const wrongSecret = await call("/api/internal/management", {
    headers: { "x-freeaviator-bridge": "segredo-errado-mas-comprido-123456" },
  });
  assert.equal(wrongSecret.status, 404);
  const fromBrowser = await call("/api/internal/management", {
    headers: { ...bridge, Origin: "https://domfelipe96.github.io" },
  });
  assert.equal(fromBrowser.status, 404);

  const created = await register(call, "Piloto Ponte", "ponte@teste.local");
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token: created.data.token });
  assert.equal(started.data.speed, 0.09);

  const updated = await call("/api/internal/settings", {
    method: "POST",
    headers: bridge,
    body: { speed: "rapido", speedAdjustPercent: 50, crashFrequency: "mais_frequentes", pointsPerX: 100 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.settings.crashFrequency, "mais");
  const invalid = await call("/api/internal/settings", {
    method: "POST", headers: bridge, body: { speedAdjustPercent: 200 },
  });
  assert.equal(invalid.status, 400);

  const management = await call("/api/internal/management", { headers: bridge });
  assert.equal(management.status, 200);
  assert.equal(management.data.accounts.length, 1);
  assert.equal(management.data.accounts[0].role, "player");
  assert.equal(management.data.accounts[0].passwordHash, undefined);
  assert.equal(management.data.settings.speedAdjustPercent, 50);

  const resetDenied = await call("/api/internal/reset-ranking", {
    method: "POST", headers: bridge, body: { confirmation: "sim" },
  });
  assert.equal(resetDenied.status, 400);
  const reset = await call("/api/internal/reset-ranking", {
    method: "POST", headers: bridge, body: { confirmation: "ZERAR" },
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.accountsPreserved, 1);
});

test("migração da conta do espaço: mesma senha (PBKDF2), recorde e histórico preservados", async (t) => {
  const crypto = require("node:crypto");
  const secret = "segredo-de-teste-da-ponte-1234567890";
  const { call, store } = await setup(t, { env: { FREEAVIATOR_SPACE_BRIDGE_SECRET: secret } });
  const bridge = { "x-freeaviator-bridge": secret };
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync("senha-do-espaco-123", salt, 210000, 32, "sha256");
  const passwordHash = `pbkdf2$210000$${salt.toString("base64")}$${hash.toString("base64")}`;

  const imported = await call("/api/internal/import-account", {
    method: "POST",
    headers: bridge,
    body: {
      nickname: "Domfelipe96",
      email: "felipe@teste.local",
      passwordHash,
      bestPoints: 498,
      bestMultiplier: 4.98,
      roundsPlayed: 7,
      history: [
        { points: 498, multiplier: 4.98, jumped: true, finishedAt: 1_699_000_000_000 },
        { points: 0, multiplier: 1.5, jumped: false, finishedAt: 1_699_100_000_000 },
      ],
    },
  });
  assert.equal(imported.status, 201);
  assert.equal(imported.data.imported, true);
  assert.equal(imported.data.me.bestPoints, 498);
  assert.equal(imported.data.me.role, "player");

  const again = await call("/api/internal/import-account", {
    method: "POST",
    headers: bridge,
    body: { nickname: "Domfelipe96", email: "felipe@teste.local", passwordHash, bestPoints: 1 },
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.imported, false);
  assert.equal(again.data.me.bestPoints, 498);

  const login = await call("/api/login", {
    method: "POST",
    body: { email: "felipe@teste.local", password: "senha-do-espaco-123" },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.me.bestPoints, 498);
  assert.equal(login.data.history.length, 2);
  const stored = await store.getAccountByEmail("felipe@teste.local");
  assert.ok(stored.passwordHash.startsWith("scrypt$"));
});
