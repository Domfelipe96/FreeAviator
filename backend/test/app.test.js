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
      FREEAVIATOR_MANAGER_ACTIVATION_CODE: "codigo-de-ativacao-de-teste",
      ...(options.env || {}),
    },
    now: () => clock,
    crashMultiplierForTest: options.crashMultiplierForTest || (() => 3),
    fetchImpl: options.fetchImpl,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, { method = "GET", body, token } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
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

  advance(2000); // voo lento: exp(0,22) ~= 1,25x
  const jumped = await call("/api/rounds/jump", {
    method: "POST",
    body: { roundId: started.data.roundId },
    token,
  });
  assert.equal(jumped.status, 200);
  assert.equal(jumped.data.crashed, false);
  assert.ok(jumped.data.round.points >= 120 && jumped.data.round.points <= 130);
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

test("gestor negado para conta comum e ativação só para o e-mail do dono com código", async (t) => {
  const { call } = await setup(t);
  const common = await register(call, "Jogador Comum", "comum@teste.local");
  const deniedOverview = await call("/api/manager/overview", { token: common.data.token });
  assert.equal(deniedOverview.status, 403);
  const deniedActivation = await call("/api/manager/activate", {
    method: "POST",
    body: { activationCode: "codigo-de-ativacao-de-teste" },
    token: common.data.token,
  });
  assert.equal(deniedActivation.status, 403);

  const owner = await register(call, "Felipe Gestor", "felipedomicianomenezes@gmail.com");
  assert.equal(owner.data.me.role, "player");
  const wrongCode = await call("/api/manager/activate", {
    method: "POST",
    body: { activationCode: "errado" },
    token: owner.data.token,
  });
  assert.equal(wrongCode.status, 403);
  const activated = await call("/api/manager/activate", {
    method: "POST",
    body: { activationCode: "codigo-de-ativacao-de-teste" },
    token: owner.data.token,
  });
  assert.equal(activated.status, 200);
  assert.equal(activated.data.me.role, "manager");

  const overview = await call("/api/manager/overview", { token: owner.data.token });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.accounts.length, 2);
  assert.equal(JSON.stringify(overview.data).includes("passwordHash"), false);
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
