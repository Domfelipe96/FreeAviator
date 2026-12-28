"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const {
  hashPassword,
  verifyPassword,
  sha256,
  tokenHash,
  sha256Hex,
  randomToken,
  safeEqual,
  parseSpaceDevicePublicKey,
  verifySpaceDeviceSignature,
} = require("./security");

// Mesmos valores do espaço do Muse (conta única: o jogo se comporta
// igual no espaço e no site oficial).
const SPEEDS = { lento: 0.09, normal: 0.14, rapido: 0.22 };
const CRASH_PROFILES = {
  menos: { base: 1.5, exponent: 0.85, min: 1.5 },
  equilibradas: { base: 1.15, exponent: 0.7, min: 1.25 },
  mais: { base: 1.1, exponent: 0.5, min: 1.15 },
};
const MAX_CRASH_MULTIPLIER = 30;
const DEFAULT_SETTINGS = {
  speed: "lento",
  speedAdjustPercent: 100,
  crashFrequency: "menos",
  pointsPerX: 100,
  maintenance: false,
  maintenanceMessage: "",
};
// Nomes usados pela tela de gestão do espaço -> nomes internos da API.
const CRASH_FREQUENCY_ALIASES = {
  menos: "menos",
  menos_frequentes: "menos",
  equilibradas: "equilibradas",
  mais: "mais",
  mais_frequentes: "mais",
};
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_MS = 30 * 60 * 1000;
const BODY_LIMIT = 16 * 1024;
// A migração da conta traz o histórico (até 500 rodadas): limite maior só
// nessa rota interna assinada.
const IMPORT_BODY_LIMIT = 128 * 1024;
// Dono/gestor: conta única do Felipe. A gestão existe só no espaço do
// Muse; aqui os e-mails do dono só identificam quem pode registrar o
// dispositivo do espaço e usar a ponte interna assinada. No site oficial
// a conta dele é jogador como qualquer outra. Os e-mails reais vivem
// somente na variável de ambiente OWNER_EMAILS do servidor (lista
// separada por vírgula; o primeiro é o de gestão, que recebe o código
// de enroll) — nunca hardcoded neste repositório público. Sem a
// variável, ninguém é reconhecido como dono (fail-closed) e o jogo de
// contas comuns segue normal.
const OWNER_NICKNAME_LOWER = "domfelipe96";
const SPACE_DEVICE_WINDOW_MS = 5 * 60 * 1000;
const SPACE_ENROLL_CODE_MS = 10 * 60 * 1000;
const SPACE_ENROLL_CODE_COOLDOWN_MS = 60 * 1000;

function createApp(options = {}) {
  const store = options.store;
  const env = options.env || process.env;
  const now = options.now || (() => Date.now());
  const crashMultiplierForTest = options.crashMultiplierForTest || null;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const allowedOrigins = String(env.ALLOWED_ORIGINS || "https://domfelipe96.github.io")
    .split(",").map((item) => item.trim()).filter(Boolean);
  const rateBuckets = new Map();
  const ownerEmailsList = String(env.OWNER_EMAILS || "")
    .split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const ownerEmails = new Set(ownerEmailsList);
  const ownerManagementEmail = ownerEmailsList[0] || "";
  const tokenSecret = env.TOKEN_SECRET || "";
  const hashToken = (value) => tokenHash(value, tokenSecret);

  function recoveryConfigured() {
    return Boolean(env.FREEAVIATOR_BREVO_API_KEY && env.FREEAVIATOR_BREVO_SENDER_EMAIL);
  }

  async function settings() {
    const saved = await store.getSettings();
    return { ...DEFAULT_SETTINGS, ...(saved || {}) };
  }

  function send(res, status, body, origin) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Cross-Origin-Resource-Policy": "same-site",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      ...(origin ? {
        "Access-Control-Allow-Origin": origin,
        "Vary": "Origin",
      } : {}),
    });
    res.end(payload);
  }

  function fail(res, status, code, message, origin) {
    send(res, status, { ok: false, error: code, message }, origin);
  }

  function rateLimitedKey(key, limit, windowMs) {
    const current = now();
    const entries = (rateBuckets.get(key) || []).filter((time) => current - time < windowMs);
    entries.push(current);
    rateBuckets.set(key, entries);
    return entries.length > limit;
  }

  function rateLimited(req, bucket, limit, windowMs) {
    // Último item do X-Forwarded-For é o acrescentado pelo proxy do
    // Render; o primeiro pode ser forjado pelo cliente para fugir do limite.
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",").map((i) => i.trim()).filter(Boolean);
    const ip = forwarded.length ? forwarded[forwarded.length - 1] : (req.socket.remoteAddress || "unknown");
    const key = `${bucket}:${ip}`;
    const current = now();
    const entries = (rateBuckets.get(key) || []).filter((time) => current - time < windowMs);
    entries.push(current);
    rateBuckets.set(key, entries);
    return entries.length > limit;
  }

  // Devolve também o corpo bruto: a assinatura do dispositivo do espaço
  // cobre o SHA-256 exato dos bytes recebidos, sem reserializar o JSON.
  async function readBody(req, limit = BODY_LIMIT) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) {
        const error = new Error("body_too_large");
        error.status = 413;
        throw error;
      }
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks);
    if (!rawBody.length) return { body: {}, rawBody };
    try {
      const parsed = JSON.parse(rawBody.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad");
      return { body: parsed, rawBody };
    } catch {
      const error = new Error("invalid_json");
      error.status = 400;
      throw error;
    }
  }

  function cleanNickname(value) {
    const nickname = String(value || "").trim().replace(/\s+/g, " ");
    return /^[\p{L}\p{N}][\p{L}\p{N} _.-]{2,23}$/u.test(nickname) ? nickname : null;
  }
  // Filtro básico de apelidos ofensivos (o apelido aparece no ranking
  // público). Normaliza acentos, caixa, separadores, camelCase e trocas
  // comuns de letras por números/símbolos (ex.: "p.u.t.4", "F0d4-se").
  // A checagem é por palavra/início/fim, para não barrar apelidos normais
  // nem palavras comuns que só contêm o trecho (ex.: "Computador10",
  // "DisputaFC", "PilotoAzul").
  const OFFENSIVE_NICKNAME_STEMS = [
    "puta", "puto", "putaria", "caralho", "porra", "merda", "bosta",
    "foda", "fodase", "fodao", "cuzao", "cuzinho", "arrombado", "babaca",
    "otario", "corno", "chifrudo", "viado", "bicha", "traveco", "macaco",
    "nazi", "hitler", "estupro", "estuprador", "pedofilo", "pedofilia",
    "fuck", "shit", "bitch", "asshole", "dick", "pussy", "cunt",
    "nigger", "nigga", "faggot", "retard", "whore", "slut", "rape",
    "rapist", "pedophile",
  ];
  function normalizeNicknameForFilter(value) {
    return String(value || "")
      .replace(/([a-zà-ÿ])([A-ZÀ-Þ])/g, "$1 $2")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[@4]/g, "a").replace(/0/g, "o").replace(/[1!|]/g, "i")
      .replace(/3/g, "e").replace(/[5$]/g, "s").replace(/7/g, "t")
      .replace(/[^a-z0-9]+/g, " ").trim();
  }
  const SAFE_NICKNAME_PREFIXES = [
    "computador", "disputa", "reputacao", "deputado", "amputado",
  ];
  function offensiveNickname(value) {
    const spaced = normalizeNicknameForFilter(value);
    if (!spaced) return false;
    const tokens = spaced.split(" ").filter(Boolean);
    const compact = tokens.join("");
    const collapsed = compact.replace(/(.)\1+/g, "$1");
    const candidates = new Set([...tokens, compact, collapsed]);
    for (const token of tokens) candidates.add(token.replace(/(.)\1+/g, "$1"));
    for (const candidate of candidates) {
      const core = candidate.replace(/^[0-9]+|[0-9]+$/g, "");
      if (SAFE_NICKNAME_PREFIXES.some((safe) => core.startsWith(safe))) continue;
      if (core === "cu" || core === "kkk") return true;
      for (const stem of OFFENSIVE_NICKNAME_STEMS) {
        const stemCollapsed = stem.replace(/(.)\1+/g, "$1");
        if (core === stem || core === stemCollapsed ||
            core.startsWith(stem) || core.endsWith(stem) ||
            core.startsWith(stemCollapsed) || core.endsWith(stemCollapsed)) {
          return true;
        }
      }
    }
    return false;
  }
  function cleanEmail(value) {
    const email = String(value || "").trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254 ? email : null;
  }
  function validPassword(value) {
    return typeof value === "string" && value.length >= 8 && value.length <= 128;
  }

  function publicAccount(account) {
    return {
      id: account.id,
      nickname: account.nickname,
      email: account.email,
      role: "player",
      bestPoints: account.bestPoints || 0,
      bestMultiplier: account.bestMultiplier || 0,
      roundsPlayed: account.roundsPlayed || 0,
    };
  }

  async function createSession(accountId) {
    const token = randomToken();
    await store.createSession({
      tokenHash: hashToken(token),
      accountId,
      createdAt: now(),
      expiresAt: now() + SESSION_MS,
    });
    return token;
  }

  async function authenticate(req) {
    const header = String(req.headers.authorization || "");
    if (!header.startsWith("Bearer ")) return null;
    const token = header.slice(7).trim();
    if (!token) return null;
    const session = await store.getSessionByHash(hashToken(token));
    if (!session || session.expiresAt <= now()) return null;
    const account = await store.getAccountById(session.accountId);
    return account ? { account, token } : null;
  }

  function drawCrashMultiplier(frequency) {
    if (crashMultiplierForTest) return crashMultiplierForTest();
    const profile = CRASH_PROFILES[frequency] || CRASH_PROFILES.menos;
    const random = Math.min(crypto.randomInt(0, 1000000) / 1000000, 0.999999);
    const crash = profile.base / Math.pow(1 - random, profile.exponent);
    return Math.min(MAX_CRASH_MULTIPLIER, Math.max(profile.min, Math.floor(crash * 100) / 100));
  }

  function publicSettings(gameSettings) {
    return {
      speed: gameSettings.speed,
      speedAdjustPercent: gameSettings.speedAdjustPercent ?? 100,
      crashFrequency: gameSettings.crashFrequency,
      pointsPerX: gameSettings.pointsPerX,
      maintenance: Boolean(gameSettings.maintenance),
      maintenanceMessage: gameSettings.maintenanceMessage || "",
    };
  }

  async function finishRound(round, points, multiplier, jumped) {
    // Encerramento atômico e idempotente: salto e consulta de queda podem
    // chegar juntos, mas só o primeiro finaliza a rodada. O outro recebe
    // o resultado já gravado, sem sobrescrever pontos nem contar de novo.
    const finished = await store.finishRoundIfActive(round.id, {
      status: "finished",
      points,
      multiplier: Math.round(multiplier * 100) / 100,
      jumped,
      finishedAt: now(),
    });
    if (!finished) return store.getRound(round.id);
    const account = await store.getAccountById(round.accountId);
    if (account) {
      await store.updateAccount(account.id, {
        roundsPlayed: (account.roundsPlayed || 0) + 1,
        bestPoints: Math.max(account.bestPoints || 0, points),
        bestMultiplier: jumped
          ? Math.max(account.bestMultiplier || 0, finished.multiplier)
          : account.bestMultiplier || 0,
      });
    }
    return finished;
  }

  async function stateFor(account) {
    const [accounts, history, gameSettings] = await Promise.all([
      store.listAccounts(),
      store.listRounds(account.id, 20),
      settings(),
    ]);
    const ranking = accounts
      .map((item) => ({
        id: item.id,
        nickname: item.nickname,
        bestPoints: item.bestPoints || 0,
        bestMultiplier: item.bestMultiplier || 0,
        roundsPlayed: item.roundsPlayed || 0,
        isFriend: (account.friends || []).includes(item.id),
        isMe: item.id === account.id,
      }))
      .sort((a, b) => b.bestPoints - a.bestPoints || b.bestMultiplier - a.bestMultiplier);
    return {
      me: publicAccount(account),
      settings: publicSettings(gameSettings),
      ranking,
      history: history.map((round) => ({
        points: round.points,
        multiplier: round.multiplier,
        jumped: round.jumped,
        finishedAt: round.finishedAt,
      })),
      recoveryAvailable: recoveryConfigured(),
    };
  }

  async function sendBrevoEmail(email, subject, textContent) {
    const response = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "api-key": env.FREEAVIATOR_BREVO_API_KEY,
      },
      body: JSON.stringify({
        sender: { name: "FreeAviator", email: env.FREEAVIATOR_BREVO_SENDER_EMAIL },
        to: [{ email }],
        subject,
        textContent,
      }),
    });
    if (!response.ok) throw new Error("brevo_failed");
  }

  async function sendResetEmail(email, code) {
    await sendBrevoEmail(
      email,
      "FreeAviator: código para redefinir sua senha",
      `Seu código de recuperação do FreeAviator é ${code}. Ele vale por 30 minutos e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail.`,
    );
  }

  function isOwnerAccount(account) {
    return Boolean(account) && ownerEmails.has(String(account.email || "").toLowerCase());
  }

  function spaceEnrollCodeHash(code) {
    return hashToken(`${ownerManagementEmail}:space-device-enroll:${code}`);
  }

  // Verifica a assinatura do dispositivo do espaço (Ed25519). Mensagem:
  // METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256HEX(corpo bruto)
  // Exige dispositivo registrado e não revogado, janela de 5 minutos,
  // nonce nunca reutilizado e assinatura válida. O nonce só é gravado
  // depois da assinatura conferir, para ninguém queimar nonce alheio.
  async function verifySpaceDevice(req, method, path, rawBody) {
    const fingerprint = String(req.headers["x-space-device"] || "").trim().toLowerCase();
    const timestampText = String(req.headers["x-space-timestamp"] || "").trim();
    const nonce = String(req.headers["x-space-nonce"] || "").trim();
    const signature = String(req.headers["x-space-signature"] || "").trim();
    if (!/^[0-9a-f]{64}$/.test(fingerprint)) return null;
    if (!/^\d{1,16}$/.test(timestampText)) return null;
    if (!/^[A-Za-z0-9._-]{8,128}$/.test(nonce)) return null;
    if (!signature || signature.length > 256) return null;
    const timestamp = Number(timestampText);
    if (!Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp) > SPACE_DEVICE_WINDOW_MS) {
      return null;
    }
    const device = await store.getSpaceDevice(fingerprint);
    if (!device || device.revoked) return null;
    const message = [method, path, timestampText, nonce, sha256Hex(rawBody)].join("\n");
    if (!verifySpaceDeviceSignature(device.publicKey, message, signature)) return null;
    const claimed = await store.claimSpaceNonce(fingerprint, nonce, timestamp);
    if (!claimed) return null;
    await store.updateSpaceDevice(fingerprint, { lastUsedAt: now() });
    return device;
  }

  const server = http.createServer(async (req, res) => {
    const origin = allowedOrigins.includes(req.headers.origin) ? req.headers.origin : null;
    try {
      if (req.method === "OPTIONS") {
        if (!origin) return fail(res, 403, "origin_not_allowed", "Origem não permitida.");
        res.writeHead(204, {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "600",
          "Vary": "Origin",
        });
        return res.end();
      }
      if (req.headers.origin && !origin) {
        return fail(res, 403, "origin_not_allowed", "Origem não permitida.");
      }

      const url = new URL(req.url, "http://localhost");
      const path = url.pathname;
      const method = req.method;

      if (method === "GET" && path === "/api/health") {
        return send(res, 200, { ok: true, service: "freeaviator-api" }, origin);
      }
      if (method === "GET" && path === "/api/config") {
        const gameSettings = await settings();
        return send(res, 200, {
          ok: true,
          recoveryAvailable: recoveryConfigured(),
          maintenance: gameSettings.maintenance,
          maintenanceMessage: gameSettings.maintenanceMessage,
        }, origin);
      }

      const { body, rawBody } = method === "POST"
        ? await readBody(req, path === "/api/internal/import-account" ? IMPORT_BODY_LIMIT : BODY_LIMIT)
        : { body: {}, rawBody: Buffer.alloc(0) };

      if (method === "POST" && path === "/api/register") {
        if (rateLimited(req, "register", 10, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const nickname = cleanNickname(body.nickname);
        const email = cleanEmail(body.email);
        if (!nickname || !email || !validPassword(body.password)) {
          return fail(res, 400, "invalid_input", "Confira apelido, e-mail e senha (mínimo de 8 caracteres).", origin);
        }
        if (offensiveNickname(nickname)) {
          return fail(res, 400, "nickname_not_allowed",
            "Esse apelido não pode aparecer no ranking. Escolha outro apelido, por favor. 🙂", origin);
        }
        if (await store.getAccountByEmail(email)) {
          return fail(res, 409, "email_taken", "Este e-mail já possui cadastro.", origin);
        }
        if (await store.getAccountByNicknameLower(nickname.toLowerCase())) {
          return fail(res, 409, "nickname_taken", "Este apelido já está em uso no ranking.", origin);
        }
        const account = await store.createAccount({
          nickname,
          nicknameLower: nickname.toLowerCase(),
          email,
          passwordHash: await hashPassword(body.password),
          role: "player",
          bestPoints: 0,
          bestMultiplier: 0,
          roundsPlayed: 0,
          friends: [],
          createdAt: now(),
        });
        const token = await createSession(account.id);
        return send(res, 201, { ok: true, token, ...(await stateFor(account)) }, origin);
      }

      if (method === "POST" && path === "/api/login") {
        if (rateLimited(req, "login", 20, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const email = cleanEmail(body.email);
        if (email && rateLimitedKey(`login-email:${sha256(email)}`, 10, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const account = email ? await store.getAccountByEmail(email) : null;
        const passwordOk = account && validPassword(body.password)
          ? await verifyPassword(body.password, account.passwordHash)
          : false;
        if (!account || !passwordOk) {
          return fail(res, 401, "invalid_credentials", "E-mail ou senha incorretos.", origin);
        }
        if (String(account.passwordHash).startsWith("pbkdf2$")) {
          await store.updateAccount(account.id, { passwordHash: await hashPassword(body.password) });
        }
        const token = await createSession(account.id);
        return send(res, 200, { ok: true, token, ...(await stateFor(account)) }, origin);
      }

      if (method === "POST" && path === "/api/password-reset/request") {
        if (rateLimited(req, "reset-request", 5, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        if (!recoveryConfigured()) {
          return fail(res, 503, "recovery_unavailable", "Recuperação de senha temporariamente indisponível.", origin);
        }
        const email = cleanEmail(body.email);
        if (email && rateLimitedKey(`reset-email:${sha256(email)}`, 3, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const account = email ? await store.getAccountByEmail(email) : null;
        if (account) {
          const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
          await store.deleteResets(email);
          await store.createReset({
            email,
            codeHash: hashToken(`${email}:${code}`),
            attempts: 0,
            createdAt: now(),
            expiresAt: now() + RESET_MS,
          });
          try {
            await sendResetEmail(email, code);
          } catch {
            await store.deleteResets(email);
            return fail(res, 503, "recovery_unavailable", "Não foi possível enviar o código agora. Tente novamente.", origin);
          }
        }
        return send(res, 200, {
          ok: true,
          message: "Se houver cadastro com esse e-mail, o código foi enviado.",
        }, origin);
      }

      if (method === "POST" && path === "/api/password-reset/confirm") {
        if (rateLimited(req, "reset-confirm", 10, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const email = cleanEmail(body.email);
        const code = String(body.code || "").trim();
        if (!email || !/^\d{6}$/.test(code) || !validPassword(body.password)) {
          return fail(res, 400, "invalid_input", "Confira e-mail, código e nova senha (mínimo de 8 caracteres).", origin);
        }
        const reset = await store.getLatestReset(email);
        const invalid = !reset || reset.expiresAt <= now() || reset.attempts >= 5 ||
          !safeEqual(reset.codeHash, hashToken(`${email}:${code}`));
        if (invalid) {
          if (reset && reset.expiresAt > now()) {
            await store.updateReset(reset.id, { attempts: (reset.attempts || 0) + 1 });
          }
          return fail(res, 400, "invalid_code", "Código inválido ou expirado.", origin);
        }
        const account = await store.getAccountByEmail(email);
        if (!account) return fail(res, 400, "invalid_code", "Código inválido ou expirado.", origin);
        await store.updateAccount(account.id, { passwordHash: await hashPassword(body.password) });
        await store.deleteResets(email);
        await store.deleteSessionsForAccount(account.id);
        return send(res, 200, { ok: true, message: "Senha redefinida. Entre com a nova senha." }, origin);
      }


      // Registro do dispositivo do espaço (ponte sem segredo manual).
      // O servidor do espaço gera um par Ed25519 e guarda a chave privada
      // só nele; aqui entra somente a chave pública. O registro exige a
      // sessão do dono (qualquer um dos dois e-mails dele) ou, antes de a
      // conta oficial existir (migração), um código de 6 dígitos enviado
      // somente ao e-mail de gestão. Pedido de
      // navegador (com Origin) é recusado: isto é servidor-a-servidor.
      if (method === "POST" && path === "/api/space-device/request-code") {
        if (req.headers.origin) {
          return fail(res, 403, "origin_not_allowed", "Origem não permitida.", origin);
        }
        if (rateLimited(req, "space-device-code", 5, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        if (!ownerManagementEmail || !recoveryConfigured()) {
          return fail(res, 503, "email_unavailable", "Envio de código temporariamente indisponível.", origin);
        }
        const latest = await store.getLatestSpaceEnrollCode(ownerManagementEmail);
        const recentActive = latest && !latest.usedAt && !latest.supersededAt &&
          latest.expiresAt > now() && now() - latest.createdAt < SPACE_ENROLL_CODE_COOLDOWN_MS;
        if (recentActive) {
          // Um código válido acabou de ser enviado: não spammar a caixa
          // do dono nem invalidar o código que ele está prestes a usar.
          return send(res, 200, { ok: true, message: "Código enviado ao e-mail do dono." }, origin);
        }
        if (await store.countSpaceEnrollCodesSince(ownerManagementEmail, now() - 60 * 60 * 1000) >= 10) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
        await store.invalidateSpaceEnrollCodes(ownerManagementEmail, now());
        const record = await store.createSpaceEnrollCode({
          email: ownerManagementEmail,
          codeHash: spaceEnrollCodeHash(code),
          attempts: 0,
          createdAt: now(),
          expiresAt: now() + SPACE_ENROLL_CODE_MS,
          usedAt: null,
          supersededAt: null,
        });
        try {
          await sendBrevoEmail(
            ownerManagementEmail,
            "FreeAviator: código para conectar o espaço do Muse",
            `Seu código para conectar o espaço do Muse ao FreeAviator é ${code}. Ele vale por 10 minutos e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail.`,
          );
        } catch {
          await store.updateSpaceEnrollCode(record.id, { supersededAt: now() });
          return fail(res, 503, "email_unavailable", "Não foi possível enviar o código agora. Tente novamente.", origin);
        }
        return send(res, 200, { ok: true, message: "Código enviado ao e-mail do dono." }, origin);
      }

      if (method === "POST" && path === "/api/space-device/enroll") {
        if (req.headers.origin) {
          return fail(res, 403, "origin_not_allowed", "Origem não permitida.", origin);
        }
        if (rateLimited(req, "space-device-enroll", 20, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const parsedKey = parseSpaceDevicePublicKey(body.publicKey);
        if (!parsedKey) {
          return fail(res, 400, "invalid_public_key", "Chave pública do dispositivo inválida.", origin);
        }
        const label = String(body.label || "").trim().replace(/\s+/g, " ").slice(0, 80) || "Espaço do Muse";
        const codeText = body.code === undefined || body.code === null ? "" : String(body.code).trim();
        let enrollCodeRecord = null;
        if (codeText) {
          if (!/^\d{6}$/.test(codeText)) {
            return fail(res, 401, "invalid_code", "Código inválido ou expirado.", origin);
          }
          const record = ownerManagementEmail
            ? await store.getLatestSpaceEnrollCode(ownerManagementEmail)
            : null;
          const active = record && !record.usedAt && !record.supersededAt &&
            record.expiresAt > now() && (record.attempts || 0) < 5;
          if (!active || !safeEqual(record.codeHash, spaceEnrollCodeHash(codeText))) {
            if (active) {
              await store.updateSpaceEnrollCode(record.id, { attempts: (record.attempts || 0) + 1 });
            }
            return fail(res, 401, "invalid_code", "Código inválido ou expirado.", origin);
          }
          enrollCodeRecord = record;
        } else {
          const auth = await authenticate(req);
          if (!auth) {
            return fail(res, 401, "unauthorized", "Entre na conta do dono para registrar o dispositivo.", origin);
          }
          if (!isOwnerAccount(auth.account)) {
            return fail(res, 403, "forbidden", "Somente a conta do dono registra o dispositivo do espaço.", origin);
          }
        }
        const existing = await store.getSpaceDevice(parsedKey.fingerprint);
        if (existing && existing.revoked) {
          // Revogado não volta: o espaço gera uma chave nova (fingerprint
          // novo) e registra de novo. O código não é consumido aqui.
          return fail(res, 403, "device_revoked", "Dispositivo revogado. Gere uma chave nova no espaço.", origin);
        }
        if (enrollCodeRecord) {
          await store.updateSpaceEnrollCode(enrollCodeRecord.id, { usedAt: now() });
        }
        if (existing) {
          const updated = await store.updateSpaceDevice(parsedKey.fingerprint, { label });
          return send(res, 200, {
            ok: true,
            fingerprint: parsedKey.fingerprint,
            label: updated ? updated.label : label,
            alreadyRegistered: true,
          }, origin);
        }
        try {
          await store.createSpaceDevice({
            fingerprint: parsedKey.fingerprint,
            publicKey: parsedKey.publicKey,
            label,
            createdAt: now(),
            lastUsedAt: null,
            revoked: false,
          });
        } catch (error) {
          // Corrida de dois registros da mesma chave: idempotente.
          const raced = error && error.code === 11000
            ? await store.getSpaceDevice(parsedKey.fingerprint)
            : null;
          if (!raced || raced.revoked) throw error;
          return send(res, 200, {
            ok: true,
            fingerprint: parsedKey.fingerprint,
            label: raced.label,
            alreadyRegistered: true,
          }, origin);
        }
        return send(res, 201, {
          ok: true,
          fingerprint: parsedKey.fingerprint,
          label,
          alreadyRegistered: false,
        }, origin);
      }

      // Ponte interna espaço do Muse -> API oficial (conta única).
      // A gestão continua existindo só no espaço: estas rotas não são
      // chamadas pelo site oficial nem por navegador algum (pedido com
      // Origin é recusado). Sem segredo manual: cada chamada é assinada
      // pela chave privada do dispositivo do espaço (Ed25519, janela de
      // 5 minutos, nonce de uso único). Gestão exige assinatura E sessão
      // do dono; a importação da conta do dono (que ainda pode não
      // existir aqui) exige só a assinatura. Qualquer falha responde
      // 404, como se a rota não existisse.
      if (path.startsWith("/api/internal/")) {
        if (req.headers.origin) return fail(res, 404, "not_found", "Rota não encontrada.", origin);
        if (rateLimited(req, "internal", 120, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const device = await verifySpaceDevice(req, method, path, rawBody);
        if (!device) return fail(res, 404, "not_found", "Rota não encontrada.", origin);
        if (!(method === "POST" && path === "/api/internal/import-account")) {
          const auth = await authenticate(req);
          if (!auth || !isOwnerAccount(auth.account)) {
            return fail(res, 404, "not_found", "Rota não encontrada.", origin);
          }
        }

        if (method === "GET" && path === "/api/internal/management") {
          const [accounts, rounds, gameSettings] = await Promise.all([
            store.listAccounts(), store.listAllRounds(), settings(),
          ]);
          const best = accounts.reduce((top, item) =>
            (item.bestPoints || 0) > (top?.bestPoints || 0) ? item : top, null);
          return send(res, 200, {
            ok: true,
            settings: publicSettings(gameSettings),
            recoveryAvailable: recoveryConfigured(),
            stats: {
              totalAccounts: accounts.length,
              totalRounds: rounds.length,
              jumpedRounds: rounds.filter((round) => round.jumped).length,
              crashedRounds: rounds.filter((round) => !round.jumped).length,
              bestPoints: best?.bestPoints || 0,
              bestNickname: best && best.bestPoints > 0 ? best.nickname : null,
            },
            accounts: accounts
              .slice()
              .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
              .map((item) => ({
                nickname: item.nickname,
                email: item.email,
                role: "player",
                createdAt: item.createdAt ? new Date(item.createdAt).toISOString() : null,
                bestPoints: item.bestPoints || 0,
                bestMultiplier: item.bestMultiplier || 0,
                roundsPlayed: item.roundsPlayed || 0,
              })),
          }, origin);
        }

        if (method === "POST" && path === "/api/internal/settings") {
          const current = await settings();
          const next = { ...current };
          if (body.speed !== undefined) {
            if (!SPEEDS[body.speed]) return fail(res, 400, "invalid_input", "Velocidade inválida.", origin);
            next.speed = body.speed;
          }
          if (body.speedAdjustPercent !== undefined) {
            const adjust = Number(body.speedAdjustPercent);
            if (!Number.isInteger(adjust) || adjust < 50 || adjust > 150) {
              return fail(res, 400, "invalid_input", "Ajuste fino entre 50% e 150%.", origin);
            }
            next.speedAdjustPercent = adjust;
          }
          if (body.crashFrequency !== undefined) {
            const frequency = CRASH_FREQUENCY_ALIASES[body.crashFrequency];
            if (!frequency) return fail(res, 400, "invalid_input", "Frequência de quedas inválida.", origin);
            next.crashFrequency = frequency;
          }
          if (body.pointsPerX !== undefined) {
            const points = Number(body.pointsPerX);
            if (!Number.isInteger(points) || points < 10 || points > 1000) {
              return fail(res, 400, "invalid_input", "Pontos por 1,00x entre 10 e 1000.", origin);
            }
            next.pointsPerX = points;
          }
          if (body.maintenance !== undefined) next.maintenance = Boolean(body.maintenance);
          if (body.maintenanceMessage !== undefined) {
            next.maintenanceMessage = String(body.maintenanceMessage).trim().slice(0, 200);
          }
          if (!next.maintenance) next.maintenanceMessage = "";
          const saved = await store.saveSettings(next);
          return send(res, 200, { ok: true, settings: publicSettings({ ...DEFAULT_SETTINGS, ...(saved || next) }) }, origin);
        }

        if (method === "POST" && path === "/api/internal/reset-ranking") {
          if (body.confirmation !== "ZERAR") {
            return fail(res, 400, "invalid_input", "Confirmação inválida.", origin);
          }
          const [accounts, rounds] = await Promise.all([store.listAccounts(), store.listAllRounds()]);
          await store.resetRanking();
          return send(res, 200, {
            ok: true,
            roundsRemoved: rounds.length,
            accountsPreserved: accounts.length,
          }, origin);
        }

        // Migração da conta que já existia no espaço: o servidor do
        // espaço envia apelido, e-mail, hash da senha (nunca a senha),
        // recorde e histórico. Só a assinatura do dispositivo registrado
        // (a conta pode ainda não existir aqui para ter sessão) e só a
        // conta do dono: um dos dois e-mails dele e apelido Domfelipe96.
        // Idempotente e sem sobrescrever: se o e-mail ou apelido já
        // existir aqui, nada muda.
        if (method === "POST" && path === "/api/internal/import-account") {
          const nickname = cleanNickname(body.nickname);
          const email = cleanEmail(body.email);
          const passwordHash = String(body.passwordHash || "");
          const hashOk = /^(pbkdf2\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+|scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+)$/.test(passwordHash);
          if (!nickname || !email || !hashOk) {
            return fail(res, 400, "invalid_input", "Dados de migração inválidos.", origin);
          }
          if (!ownerEmails.has(email) || nickname.toLowerCase() !== OWNER_NICKNAME_LOWER) {
            return fail(res, 403, "forbidden", "A migração só aceita a conta do dono.", origin);
          }
          const existing = (await store.getAccountByEmail(email)) ||
            (await store.getAccountByNicknameLower(nickname.toLowerCase()));
          if (existing) {
            return send(res, 200, { ok: true, imported: false, me: publicAccount(existing) }, origin);
          }
          const history = Array.isArray(body.history) ? body.history.slice(0, 500) : [];
          const cleanHistory = history
            .map((round) => ({
              points: Math.max(0, Math.floor(Number(round?.points) || 0)),
              multiplier: Math.max(0, Number(round?.multiplier) || 0),
              jumped: Boolean(round?.jumped),
              finishedAt: Number(round?.finishedAt) || now(),
            }))
            .filter((round) => round.multiplier > 0);
          const account = await store.createAccount({
            nickname,
            nicknameLower: nickname.toLowerCase(),
            email,
            passwordHash,
            role: "player",
            bestPoints: Math.max(0, Math.floor(Number(body.bestPoints) || 0)),
            bestMultiplier: Math.max(0, Number(body.bestMultiplier) || 0),
            roundsPlayed: Math.max(cleanHistory.length, Math.floor(Number(body.roundsPlayed) || 0)),
            friends: [],
            createdAt: Number(body.createdAt) || now(),
          });
          for (const round of cleanHistory) {
            await store.createRound({
              accountId: account.id,
              status: "finished",
              startedAt: round.finishedAt,
              finishedAt: round.finishedAt,
              points: round.points,
              multiplier: Math.round(round.multiplier * 100) / 100,
              jumped: round.jumped,
            });
          }
          return send(res, 201, { ok: true, imported: true, me: publicAccount(account) }, origin);
        }

        return fail(res, 404, "not_found", "Rota não encontrada.", origin);
      }

      const auth = await authenticate(req);
      if (!auth) return fail(res, 401, "unauthorized", "Entre na sua conta para continuar.", origin);
      const { account } = auth;

      if (method === "POST" && path === "/api/logout") {
        await store.deleteSession(hashToken(auth.token));
        return send(res, 200, { ok: true }, origin);
      }
      if (method === "GET" && path === "/api/state") {
        return send(res, 200, { ok: true, ...(await stateFor(account)) }, origin);
      }

      if (method === "POST" && path === "/api/rounds/start") {
        const gameSettings = await settings();
        if (gameSettings.maintenance) {
          return fail(res, 503, "maintenance",
            gameSettings.maintenanceMessage || "Jogo pausado para manutenção.", origin);
        }
        const adjust = Math.min(150, Math.max(50, Number(gameSettings.speedAdjustPercent) || 100));
        const speed = (SPEEDS[gameSettings.speed] || SPEEDS.lento) * (adjust / 100);
        const crashMultiplier = drawCrashMultiplier(gameSettings.crashFrequency);
        // Uma rodada ativa por conta: se já houver uma em andamento
        // (inclusive toque duplo/concorrência), recusa com resposta
        // clara em vez de criar outra. Encerrar libera a próxima.
        const round = await store.createRoundIfNoActive({
          accountId: account.id,
          status: "active",
          startedAt: now(),
          durationMs: Math.round((Math.log(crashMultiplier) / speed) * 1000),
          crashMultiplier,
          speed,
          pointsPerX: gameSettings.pointsPerX,
        }, now());
        if (!round) {
          return fail(res, 409, "round_active",
            "Você já tem uma rodada em andamento. Pule ou aguarde a queda para decolar de novo.", origin);
        }
        return send(res, 201, {
          ok: true,
          roundId: round.id,
          serverNow: now(),
          speed,
          pointsPerX: gameSettings.pointsPerX,
        }, origin);
      }

      if (method === "POST" && path === "/api/rounds/jump") {
        const round = await store.getRound(String(body.roundId || ""));
        if (!round || round.accountId !== account.id) {
          return fail(res, 400, "invalid_round", "Rodada inválida.", origin);
        }
        if (round.status !== "active") {
          return send(res, 200, { ok: true, crashed: !round.jumped, round, me: publicAccount(await store.getAccountById(account.id)) }, origin);
        }
        const elapsedMs = now() - round.startedAt;
        // Tolerância de rede: vale o instante do toque na tela. Se o jogador
        // apertou antes da queda e o pedido só chegou depois (até 1,5s de
        // atraso), o salto conta com os pontos do toque, não da chegada.
        const pressedMs = Number(body.pressedElapsedMs);
        const pressedBeforeCrash = Number.isFinite(pressedMs) && pressedMs >= 0 &&
          pressedMs < round.durationMs && elapsedMs - pressedMs <= 1500;
        if (elapsedMs >= round.durationMs && !pressedBeforeCrash) {
          const finished = await finishRound(round, 0, round.crashMultiplier, false);
          return send(res, 200, { ok: true, crashed: !finished.jumped, round: finished, me: publicAccount(await store.getAccountById(account.id)) }, origin);
        }
        const effectiveMs = pressedBeforeCrash ? Math.min(pressedMs, elapsedMs) : elapsedMs;
        const multiplier = Math.exp((effectiveMs / 1000) * round.speed);
        const points = Math.floor(multiplier * round.pointsPerX);
        const finished = await finishRound(round, points, multiplier, true);
        return send(res, 200, { ok: true, crashed: !finished.jumped, round: finished, me: publicAccount(await store.getAccountById(account.id)) }, origin);
      }

      if (method === "GET" && path === "/api/rounds/state") {
        const round = await store.getRound(String(url.searchParams.get("roundId") || ""));
        if (!round || round.accountId !== account.id) {
          return fail(res, 400, "invalid_round", "Rodada inválida.", origin);
        }
        if (round.status === "active" && now() - round.startedAt >= round.durationMs) {
          const finished = await finishRound(round, 0, round.crashMultiplier, false);
          if (!finished.jumped) {
            return send(res, 200, { ok: true, status: "crashed", round: finished, me: publicAccount(await store.getAccountById(account.id)) }, origin);
          }
          return send(res, 200, { ok: true, status: "jumped", round: finished, me: publicAccount(await store.getAccountById(account.id)) }, origin);
        }
        if (round.status === "finished") {
          return send(res, 200, { ok: true, status: round.jumped ? "jumped" : "crashed", round, me: publicAccount(await store.getAccountById(account.id)) }, origin);
        }
        return send(res, 200, { ok: true, status: round.status, serverNow: now() }, origin);
      }

      if (method === "POST" && path === "/api/friends/toggle") {
        const target = await store.getAccountByNicknameLower(String(body.nickname || "").trim().toLowerCase());
        if (!target || target.id === account.id) {
          return fail(res, 400, "invalid_friend", "Jogador não encontrado.", origin);
        }
        const friends = new Set(account.friends || []);
        if (friends.has(target.id)) friends.delete(target.id); else friends.add(target.id);
        const updated = await store.updateAccount(account.id, { friends: [...friends] });
        return send(res, 200, { ok: true, ...(await stateFor(updated)) }, origin);
      }

      return fail(res, 404, "not_found", "Rota não encontrada.", origin);
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error("freeaviator-api error:", error.message);
      return fail(res, status, status === 413 ? "body_too_large" : "server_error",
        status === 413 ? "Pedido muito grande." : "Algo deu errado. Tente novamente.", origin);
    }
  });

  return server;
}

module.exports = { createApp, DEFAULT_SETTINGS };
