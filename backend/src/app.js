"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { hashPassword, verifyPassword, sha256, randomToken, safeEqual } = require("./security");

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

function createApp(options = {}) {
  const store = options.store;
  const env = options.env || process.env;
  const now = options.now || (() => Date.now());
  const crashMultiplierForTest = options.crashMultiplierForTest || null;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const allowedOrigins = String(env.ALLOWED_ORIGINS || "https://domfelipe96.github.io")
    .split(",").map((item) => item.trim()).filter(Boolean);
  const rateBuckets = new Map();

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

  function rateLimited(req, bucket, limit, windowMs) {
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
      .split(",")[0].trim();
    const key = `${bucket}:${ip}`;
    const current = now();
    const entries = (rateBuckets.get(key) || []).filter((time) => current - time < windowMs);
    entries.push(current);
    rateBuckets.set(key, entries);
    return entries.length > limit;
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        const error = new Error("body_too_large");
        error.status = 413;
        throw error;
      }
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad");
      return parsed;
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
      tokenHash: sha256(token),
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
    const session = await store.getSessionByHash(sha256(token));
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

  async function sendResetEmail(email, code) {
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
        subject: "FreeAviator: código para redefinir sua senha",
        textContent: `Seu código de recuperação do FreeAviator é ${code}. Ele vale por 30 minutos e só pode ser usado uma vez. Se não foi você que pediu, ignore este e-mail.`,
      }),
    });
    if (!response.ok) throw new Error("brevo_failed");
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

      const body = method === "POST" ? await readBody(req) : {};

      if (method === "POST" && path === "/api/register") {
        if (rateLimited(req, "register", 10, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
        }
        const nickname = cleanNickname(body.nickname);
        const email = cleanEmail(body.email);
        if (!nickname || !email || !validPassword(body.password)) {
          return fail(res, 400, "invalid_input", "Confira apelido, e-mail e senha (mínimo de 8 caracteres).", origin);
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
        const account = email ? await store.getAccountByEmail(email) : null;
        if (account) {
          const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
          await store.deleteResets(email);
          await store.createReset({
            email,
            codeHash: sha256(`${email}:${code}`),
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
          !safeEqual(reset.codeHash, sha256(`${email}:${code}`));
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


      // Ponte interna espaço do Muse -> API oficial (conta única).
      // A gestão continua existindo só no espaço: estas rotas não são
      // chamadas pelo site oficial nem por navegador algum. Exigem o
      // segredo compartilhado (variável secreta do servidor, conhecida
      // só pelo servidor do espaço) e recusam qualquer pedido com
      // Origin (navegador). Sem o segredo configurado, respondem 404
      // como se não existissem.
      if (path.startsWith("/api/internal/")) {
        const bridgeSecret = String(env.FREEAVIATOR_SPACE_BRIDGE_SECRET || "");
        const provided = String(req.headers["x-freeaviator-bridge"] || "");
        const bridgeOk = bridgeSecret.length >= 32 && !req.headers.origin &&
          provided.length >= 32 && safeEqual(provided, bridgeSecret);
        if (!bridgeOk) return fail(res, 404, "not_found", "Rota não encontrada.", origin);
        if (rateLimited(req, "internal", 120, 15 * 60 * 1000)) {
          return fail(res, 429, "rate_limited", "Muitas tentativas. Aguarde alguns minutos.", origin);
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
        // recorde e histórico. Idempotente e sem sobrescrever: se o
        // e-mail ou apelido já existir aqui, nada muda.
        if (method === "POST" && path === "/api/internal/import-account") {
          const nickname = cleanNickname(body.nickname);
          const email = cleanEmail(body.email);
          const passwordHash = String(body.passwordHash || "");
          const hashOk = /^(pbkdf2\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+|scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+)$/.test(passwordHash);
          if (!nickname || !email || !hashOk) {
            return fail(res, 400, "invalid_input", "Dados de migração inválidos.", origin);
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
        await store.deleteSession(sha256(auth.token));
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
        const round = await store.createRound({
          accountId: account.id,
          status: "active",
          startedAt: now(),
          durationMs: Math.round((Math.log(crashMultiplier) / speed) * 1000),
          crashMultiplier,
          speed,
          pointsPerX: gameSettings.pointsPerX,
        });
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
