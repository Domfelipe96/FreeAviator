"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createApp } = require("../src/app");
const { MemoryStore } = require("../src/store");

const OWNER_EMAIL = "dono@exemplo.test"; // gestão fictício: recebe o código de enroll
const OWNER_MAIN_EMAIL = "principal@exemplo.test"; // principal fictício

// Dispositivo do espaço como o servidor do espaço faz: par Ed25519,
// chave pública SPKI DER em base64, fingerprint SHA-256 hex do DER e
// assinatura sobre METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256HEX(corpo bruto).
function makeDevice() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ type: "spki", format: "der" });
  return {
    privateKey,
    publicKey: der.toString("base64"),
    fingerprint: crypto.createHash("sha256").update(der).digest("hex"),
  };
}

function signedHeaders(device, method, path, body, timestamp, nonce) {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const usedNonce = nonce || crypto.randomBytes(16).toString("hex");
  const message = [
    method,
    path,
    String(timestamp),
    usedNonce,
    crypto.createHash("sha256").update(raw).digest("hex"),
  ].join("\n");
  return {
    "x-space-device": device.fingerprint,
    "x-space-timestamp": String(timestamp),
    "x-space-nonce": usedNonce,
    "x-space-signature": crypto.sign(null, Buffer.from(message, "utf8"), device.privateKey).toString("base64url"),
  };
}

async function setup(t, options = {}) {
  let clock = 1_700_000_000_000;
  const store = new MemoryStore();
  await store.init();
  const server = createApp({
    store,
    env: {
      ALLOWED_ORIGINS: "https://domfelipe96.github.io",
      // Dono fictício via ambiente, como no Render (gestão primeiro).
      OWNER_EMAILS: `${OWNER_EMAIL}, ${OWNER_MAIN_EMAIL}`,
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
  return { call, base, store, advance: (ms) => { clock += ms; }, now: () => clock };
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

test("apelido ofensivo é recusado e apelido normal entra", async (t) => {
  const { call, advance } = await setup(t);
  const ofensivos = [
    "Puta10", "p.u.t.a", "F0d4-se", "ViadoFC", "Cuzão", "puuuta",
    "Caralho10", "FuckYou", "NaziFC", "xMerda",
  ];
  for (const [i, nickname] of ofensivos.entries()) {
    const res = await register(call, nickname, `ofensivo${i}@teste.local`);
    assert.equal(res.status, 400, nickname);
    assert.equal(res.data.error, "nickname_not_allowed", nickname);
    assert.match(res.data.message, /Escolha outro apelido/);
  }
  advance(16 * 60 * 1000); // sai da janela do limite de cadastros
  // Normais e palavras comuns que só contêm o trecho.
  for (const [i, nickname] of ["PilotoAzul", "Domfelipe96", "Computador10", "DisputaFC", "FielTorcedor"].entries()) {
    const created = await register(call, nickname, `normal${i}@teste.local`);
    assert.equal(created.status, 201, nickname);
    assert.equal(created.data.me.nickname, nickname);
    assert.equal(created.data.me.role, "player");
  }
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
  const owner = await register(call, "Felipe Jogador", OWNER_EMAIL);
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

test("ponte sem assinatura responde 404, enroll sem auth é recusado e segredo antigo não vale", async (t) => {
  // Mesmo com a variável antiga presente no servidor, ela não abre nada.
  const { call } = await setup(t, {
    env: { FREEAVIATOR_SPACE_BRIDGE_SECRET: "segredo-antigo-da-ponte-1234567890" },
  });
  const owner = await register(call, "Domfelipe96", OWNER_EMAIL);
  for (const [path, method] of [
    ["/api/internal/management", "GET"],
    ["/api/internal/settings", "POST"],
    ["/api/internal/reset-ranking", "POST"],
    ["/api/internal/import-account", "POST"],
  ]) {
    const body = method === "POST" ? {} : undefined;
    assert.equal((await call(path, { method, body })).status, 404, path);
    assert.equal((await call(path, {
      method,
      body,
      headers: { "x-freeaviator-bridge": "segredo-antigo-da-ponte-1234567890" },
    })).status, 404, path);
    // Sessão do dono sozinha, sem assinatura do dispositivo, também não.
    assert.equal((await call(path, { method, body, token: owner.data.token })).status, 404, path);
  }

  const device = makeDevice();
  const noAuth = await call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(noAuth.status, 401);

  const other = await register(call, "Jogador Comum", "comum@teste.local");
  const nonOwner = await call("/api/space-device/enroll", {
    method: "POST",
    token: other.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(nonOwner.status, 403);

  const invalidKey = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    body: { publicKey: "chave-invalida", label: "Espaço do Muse" },
  });
  assert.equal(invalidKey.status, 400);

  const fromBrowser = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    headers: { Origin: "https://domfelipe96.github.io" },
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(fromBrowser.status, 403);

  const codeFromBrowser = await call("/api/space-device/request-code", {
    method: "POST",
    headers: { Origin: "https://domfelipe96.github.io" },
    body: {},
  });
  assert.equal(codeFromBrowser.status, 403);
  const codeNoBrevo = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(codeNoBrevo.status, 503);
});

test("enroll por sessão do dono e gestão só com assinatura + sessão do dono", async (t) => {
  const { call, store, now } = await setup(t);
  const owner = await register(call, "Domfelipe96", OWNER_EMAIL);
  const piloto = await register(call, "Piloto Ponte", "ponte@teste.local");
  const device = makeDevice();

  const enrolled = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(enrolled.status, 201);
  assert.equal(enrolled.data.fingerprint, device.fingerprint);
  assert.equal(enrolled.data.alreadyRegistered, false);
  const again = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(again.status, 200);
  assert.equal(again.data.alreadyRegistered, true);
  const stored = await store.getSpaceDevice(device.fingerprint);
  assert.equal(stored.publicKey, device.publicKey);
  assert.equal(stored.revoked, false);

  const managementPath = "/api/internal/management";
  const signedOnly = await call(managementPath, {
    headers: signedHeaders(device, "GET", managementPath, undefined, now()),
  });
  assert.equal(signedOnly.status, 404);
  const signedNonOwner = await call(managementPath, {
    token: piloto.data.token,
    headers: signedHeaders(device, "GET", managementPath, undefined, now()),
  });
  assert.equal(signedNonOwner.status, 404);
  const fromBrowser = await call(managementPath, {
    token: owner.data.token,
    headers: {
      ...signedHeaders(device, "GET", managementPath, undefined, now()),
      Origin: "https://domfelipe96.github.io",
    },
  });
  assert.equal(fromBrowser.status, 404);

  const unknown = makeDevice();
  const unknownDevice = await call(managementPath, {
    token: owner.data.token,
    headers: signedHeaders(unknown, "GET", managementPath, undefined, now()),
  });
  assert.equal(unknownDevice.status, 404);

  const expired = await call(managementPath, {
    token: owner.data.token,
    headers: signedHeaders(device, "GET", managementPath, undefined, now() - 6 * 60 * 1000),
  });
  assert.equal(expired.status, 404);
  const future = await call(managementPath, {
    token: owner.data.token,
    headers: signedHeaders(device, "GET", managementPath, undefined, now() + 6 * 60 * 1000),
  });
  assert.equal(future.status, 404);

  // Replay: o mesmo pedido assinado (mesmo nonce) só vale uma vez.
  const replayHeaders = signedHeaders(device, "GET", managementPath, undefined, now());
  const first = await call(managementPath, { token: owner.data.token, headers: replayHeaders });
  assert.equal(first.status, 200);
  assert.equal(first.data.accounts.length, 2);
  assert.equal(first.data.accounts[0].passwordHash, undefined);
  const replay = await call(managementPath, { token: owner.data.token, headers: replayHeaders });
  assert.equal(replay.status, 404);
  assert.ok((await store.getSpaceDevice(device.fingerprint)).lastUsedAt);

  // Corpo adulterado depois de assinar não confere.
  const settingsPath = "/api/internal/settings";
  const signedBody = { speed: "rapido", speedAdjustPercent: 50, crashFrequency: "mais_frequentes", pointsPerX: 100 };
  const tampered = await call(settingsPath, {
    method: "POST",
    token: owner.data.token,
    headers: signedHeaders(device, "POST", settingsPath, signedBody, now()),
    body: { ...signedBody, pointsPerX: 1000 },
  });
  assert.equal(tampered.status, 404);
  const updated = await call(settingsPath, {
    method: "POST",
    token: owner.data.token,
    headers: signedHeaders(device, "POST", settingsPath, signedBody, now()),
    body: signedBody,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.settings.crashFrequency, "mais");
  assert.equal(updated.data.settings.speedAdjustPercent, 50);

  const resetPath = "/api/internal/reset-ranking";
  const resetDeniedBody = { confirmation: "sim" };
  const resetDenied = await call(resetPath, {
    method: "POST",
    token: owner.data.token,
    headers: signedHeaders(device, "POST", resetPath, resetDeniedBody, now()),
    body: resetDeniedBody,
  });
  assert.equal(resetDenied.status, 400);
  const resetBody = { confirmation: "ZERAR" };
  const reset = await call(resetPath, {
    method: "POST",
    token: owner.data.token,
    headers: signedHeaders(device, "POST", resetPath, resetBody, now()),
    body: resetBody,
  });
  assert.equal(reset.status, 200);
  assert.equal(reset.data.accountsPreserved, 2);

  // Revogado no banco: assinatura para de valer e o mesmo fingerprint
  // não se registra de novo (o espaço gera chave nova).
  await store.updateSpaceDevice(device.fingerprint, { revoked: true });
  const revokedCall = await call(managementPath, {
    token: owner.data.token,
    headers: signedHeaders(device, "GET", managementPath, undefined, now()),
  });
  assert.equal(revokedCall.status, 404);
  const revokedEnroll = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(revokedEnroll.status, 403);
  assert.equal(revokedEnroll.data.error, "device_revoked");
});

test("enroll por código de e-mail do dono e migração só da conta do dono", async (t) => {
  const sentEmails = [];
  const { call, store, now, advance } = await setup(t, {
    env: {
      FREEAVIATOR_BREVO_API_KEY: "chave-de-teste",
      FREEAVIATOR_BREVO_SENDER_EMAIL: "remetente@teste.local",
    },
    fetchImpl: async (url, options) => {
      sentEmails.push(JSON.parse(options.body));
      return { ok: true };
    },
  });
  const device = makeDevice();

  // Conta oficial ainda não existe: código vai só para o e-mail do dono.
  const requested = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(requested.status, 200);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to[0].email, OWNER_EMAIL);
  const code = sentEmails[0].textContent.match(/\b(\d{6})\b/)[1];

  // Pedido repetido na sequência não manda outro e-mail nem invalida o código.
  const repeated = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(repeated.status, 200);
  assert.equal(sentEmails.length, 1);

  const wrongCode = await call("/api/space-device/enroll", {
    method: "POST",
    body: {
      publicKey: device.publicKey,
      label: "Espaço do Muse",
      code: code === "000000" ? "111111" : "000000",
    },
  });
  assert.equal(wrongCode.status, 401);

  const enrolled = await call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: device.publicKey, label: "Espaço do Muse", code },
  });
  assert.equal(enrolled.status, 201);
  assert.equal(enrolled.data.fingerprint, device.fingerprint);

  // Código é de uso único: não registra outro dispositivo.
  const otherDevice = makeDevice();
  const reused = await call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: otherDevice.publicKey, label: "Outro", code },
  });
  assert.equal(reused.status, 401);

  // Importação: só assinatura, mas só e-mail/apelido do dono.
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync("senha-do-espaco-123", salt, 210000, 32, "sha256");
  const passwordHash = `pbkdf2$210000$${salt.toString("base64")}$${hash.toString("base64")}`;
  const importPath = "/api/internal/import-account";
  async function importAccount(body) {
    return call(importPath, {
      method: "POST",
      headers: signedHeaders(device, "POST", importPath, body, now()),
      body,
    });
  }
  const wrongEmail = await importAccount({
    nickname: "Domfelipe96", email: "outra@teste.local", passwordHash, bestPoints: 498,
  });
  assert.equal(wrongEmail.status, 403);
  const wrongNickname = await importAccount({
    nickname: "Outro Apelido", email: OWNER_EMAIL, passwordHash, bestPoints: 498,
  });
  assert.equal(wrongNickname.status, 403);
  assert.equal(await store.getAccountByEmail(OWNER_EMAIL), null);

  const importBody = {
    nickname: "Domfelipe96",
    email: OWNER_EMAIL,
    passwordHash,
    bestPoints: 498,
    bestMultiplier: 4.98,
    roundsPlayed: 7,
    history: [
      { points: 498, multiplier: 4.98, jumped: true, finishedAt: 1_699_000_000_000 },
      { points: 0, multiplier: 1.5, jumped: false, finishedAt: 1_699_100_000_000 },
    ],
  };
  const imported = await importAccount(importBody);
  assert.equal(imported.status, 201);
  assert.equal(imported.data.imported, true);
  assert.equal(imported.data.me.bestPoints, 498);
  assert.equal(imported.data.me.role, "player");

  const againBody = { nickname: "Domfelipe96", email: OWNER_EMAIL, passwordHash, bestPoints: 1 };
  const again = await importAccount(againBody);
  assert.equal(again.status, 200);
  assert.equal(again.data.imported, false);
  assert.equal(again.data.me.bestPoints, 498);

  // Mesma senha do espaço vale no oficial e o hash é regravado como scrypt.
  const login = await call("/api/login", {
    method: "POST",
    body: { email: OWNER_EMAIL, password: "senha-do-espaco-123" },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.me.bestPoints, 498);
  assert.equal(login.data.history.length, 2);
  const stored = await store.getAccountByEmail(OWNER_EMAIL);
  assert.ok(stored.passwordHash.startsWith("scrypt$"));

  // Código expirado (10 min) não registra; um novo código registra.
  advance(11 * 60 * 1000);
  const requestedAgain = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(requestedAgain.status, 200);
  assert.equal(sentEmails.length, 2);
  const expiredCode = sentEmails[1].textContent.match(/\b(\d{6})\b/)[1];
  advance(11 * 60 * 1000);
  const expiredEnroll = await call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: otherDevice.publicKey, label: "Outro", code: expiredCode },
  });
  assert.equal(expiredEnroll.status, 401);

  const requestedFresh = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(requestedFresh.status, 200);
  assert.equal(sentEmails.length, 3);
  const freshCode = sentEmails[2].textContent.match(/\b(\d{6})\b/)[1];
  const freshEnroll = await call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: otherDevice.publicKey, label: "Outro", code: freshCode },
  });
  assert.equal(freshEnroll.status, 201);
});

test("e-mail principal também é dono: enroll, gestão e importação; código só no de gestão", async (t) => {
  // Sessão do e-mail principal registra o dispositivo e usa a gestão.
  const { call, now } = await setup(t);
  const ownerMain = await register(call, "Domfelipe96", OWNER_MAIN_EMAIL);
  assert.equal(ownerMain.status, 201);
  const device = makeDevice();
  const enrolled = await call("/api/space-device/enroll", {
    method: "POST",
    token: ownerMain.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(enrolled.status, 201);
  assert.equal(enrolled.data.fingerprint, device.fingerprint);

  const managementPath = "/api/internal/management";
  const management = await call(managementPath, {
    token: ownerMain.data.token,
    headers: signedHeaders(device, "GET", managementPath, undefined, now()),
  });
  assert.equal(management.status, 200);
  assert.equal(management.data.accounts.length, 1);
  assert.equal(management.data.accounts[0].email, OWNER_MAIN_EMAIL);

  const settingsPath = "/api/internal/settings";
  const settingsBody = { speed: "normal" };
  const settings = await call(settingsPath, {
    method: "POST",
    token: ownerMain.data.token,
    headers: signedHeaders(device, "POST", settingsPath, settingsBody, now()),
    body: settingsBody,
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.data.settings.speed, "normal");

  // Importação da conta do espaço com o e-mail principal (base nova):
  // o código de enroll continua indo só ao e-mail de gestão.
  const sentEmails = [];
  const fresh = await setup(t, {
    env: {
      FREEAVIATOR_BREVO_API_KEY: "chave-de-teste",
      FREEAVIATOR_BREVO_SENDER_EMAIL: "remetente@teste.local",
    },
    fetchImpl: async (url, options) => {
      sentEmails.push(JSON.parse(options.body));
      return { ok: true };
    },
  });
  const freshDevice = makeDevice();
  const requested = await fresh.call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(requested.status, 200);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to[0].email, OWNER_EMAIL);
  const code = sentEmails[0].textContent.match(/\b(\d{6})\b/)[1];
  const freshEnrolled = await fresh.call("/api/space-device/enroll", {
    method: "POST",
    body: { publicKey: freshDevice.publicKey, label: "Espaço do Muse", code },
  });
  assert.equal(freshEnrolled.status, 201);

  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync("senha-do-espaco-123", salt, 210000, 32, "sha256");
  const passwordHash = `pbkdf2$210000$${salt.toString("base64")}$${hash.toString("base64")}`;
  const importPath = "/api/internal/import-account";
  async function importAccount(body) {
    return fresh.call(importPath, {
      method: "POST",
      headers: signedHeaders(freshDevice, "POST", importPath, body, fresh.now()),
      body,
    });
  }
  const wrongNickname = await importAccount({
    nickname: "Outro Apelido", email: OWNER_MAIN_EMAIL, passwordHash, bestPoints: 498,
  });
  assert.equal(wrongNickname.status, 403);
  const wrongEmail = await importAccount({
    nickname: "Domfelipe96", email: "outra@teste.local", passwordHash, bestPoints: 498,
  });
  assert.equal(wrongEmail.status, 403);
  assert.equal(await fresh.store.getAccountByEmail(OWNER_MAIN_EMAIL), null);

  const imported = await importAccount({
    nickname: "Domfelipe96",
    email: OWNER_MAIN_EMAIL,
    passwordHash,
    bestPoints: 498,
    bestMultiplier: 4.98,
    roundsPlayed: 1,
    history: [{ points: 498, multiplier: 4.98, jumped: true, finishedAt: 1_699_000_000_000 }],
  });
  assert.equal(imported.status, 201);
  assert.equal(imported.data.imported, true);
  assert.equal(imported.data.me.email, OWNER_MAIN_EMAIL);
  assert.equal(imported.data.me.bestPoints, 498);

  const login = await fresh.call("/api/login", {
    method: "POST",
    body: { email: OWNER_MAIN_EMAIL, password: "senha-do-espaco-123" },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.me.bestPoints, 498);
});

test("TOKEN_SECRET: sessão guardada como HMAC, login segue funcionando", async (t) => {
  const secret = "segredo-de-teste-com-mais-de-32-caracteres";
  const { call, store } = await setup(t, { env: { TOKEN_SECRET: secret } });
  const created = await register(call, "PilotoHmac", "hmac@exemplo.com");
  assert.equal(created.status, 201);
  const token = created.data.token;
  const plain = crypto.createHash("sha256").update(token).digest("hex");
  const hmac = crypto.createHmac("sha256", secret).update(token).digest("hex");
  assert.equal(await store.getSessionByHash(plain), null);
  assert.ok(await store.getSessionByHash(hmac));
  const state = await call("/api/state", { token });
  assert.equal(state.status, 200);
});

test("rate limit de login por e-mail mesmo trocando o X-Forwarded-For", async (t) => {
  const { call } = await setup(t);
  await register(call, "PilotoLimite", "limite@exemplo.com");
  let last;
  for (let i = 0; i < 11; i += 1) {
    last = await call("/api/login", {
      method: "POST",
      body: { email: "limite@exemplo.com", password: "senha-errada-123" },
      headers: { "x-forwarded-for": `203.0.113.${i}, 198.51.100.1` },
    });
  }
  assert.equal(last.status, 429);
});

test("headers de segurança na API", async (t) => {
  const { base } = await setup(t);
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(res.headers.get("permissions-policy"), /camera=\(\)/);
});

test("uma rodada ativa por conta: segunda decolagem recusada e liberada após encerrar", async (t) => {
  const { call, advance } = await setup(t, { crashMultiplierForTest: () => 4 });
  const created = await register(call, "Piloto Único", "unico@teste.local");
  const token = created.data.token;
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(started.status, 201);

  const second = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(second.status, 409);
  assert.equal(second.data.error, "round_active");

  // Encerra com salto: a próxima decolagem é liberada normalmente.
  advance(2000);
  const jumped = await call("/api/rounds/jump", {
    method: "POST",
    body: { roundId: started.data.roundId },
    token,
  });
  assert.equal(jumped.status, 200);
  const again = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(again.status, 201);
  assert.notEqual(again.data.roundId, started.data.roundId);
});

test("concorrência: decolagens simultâneas não criam duas rodadas ativas", async (t) => {
  const { call, store } = await setup(t, { crashMultiplierForTest: () => 4 });
  const created = await register(call, "Piloto Duplo", "duplo@teste.local");
  const token = created.data.token;
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      call("/api/rounds/start", { method: "POST", body: {}, token })),
  );
  const created201 = results.filter((r) => r.status === 201);
  const refused = results.filter((r) => r.status === 409 && r.data.error === "round_active");
  assert.equal(created201.length, 1);
  assert.equal(refused.length, 4);
  const active = [...store.rounds.values()].filter((r) => r.status === "active");
  assert.equal(active.length, 1);
  assert.equal(active[0].id, created201[0].data.roundId);
});

test("rodada abandonada além da queda não bloqueia a conta para sempre", async (t) => {
  const { call, advance } = await setup(t, { crashMultiplierForTest: () => 1.2 });
  const created = await register(call, "Piloto Sumido", "sumido@teste.local");
  const token = created.data.token;
  const started = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(started.status, 201);
  advance(60_000); // queda já passou e ninguém consultou/pulou
  const again = await call("/api/rounds/start", { method: "POST", body: {}, token });
  assert.equal(again.status, 201);
});

test("OWNER_EMAILS do ambiente reconhece o dono, normalizando caixa e espaços", async (t) => {
  const { call } = await setup(t, {
    env: { OWNER_EMAILS: `  ${OWNER_EMAIL.toUpperCase()} , ${OWNER_MAIN_EMAIL}  ` },
  });
  const owner = await register(call, "Domfelipe96", OWNER_EMAIL);
  assert.equal(owner.status, 201);
  const device = makeDevice();
  const enrolled = await call("/api/space-device/enroll", {
    method: "POST",
    token: owner.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(enrolled.status, 201);
});

test("sem OWNER_EMAILS ninguém é dono (fail-closed) e o jogo comum segue normal", async (t) => {
  const { call } = await setup(t, { env: { OWNER_EMAILS: "" } });
  const wouldBeOwner = await register(call, "Domfelipe96", OWNER_EMAIL);
  assert.equal(wouldBeOwner.status, 201);
  assert.equal(wouldBeOwner.data.me.role, "player");

  const device = makeDevice();
  const enroll = await call("/api/space-device/enroll", {
    method: "POST",
    token: wouldBeOwner.data.token,
    body: { publicKey: device.publicKey, label: "Espaço do Muse" },
  });
  assert.equal(enroll.status, 403);

  const code = await call("/api/space-device/request-code", { method: "POST", body: {} });
  assert.equal(code.status, 503);

  const login = await call("/api/login", {
    method: "POST",
    body: { email: OWNER_EMAIL, password: "senha-de-teste-123" },
  });
  assert.equal(login.status, 200);
  const started = await call("/api/rounds/start", {
    method: "POST",
    body: {},
    token: login.data.token,
  });
  assert.equal(started.status, 201);
});
