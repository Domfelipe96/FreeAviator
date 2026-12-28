"use strict";

// Duas implementações da mesma interface:
// - MongoStore: produção (MongoDB Atlas próprio do FreeAviator).
// - MemoryStore: somente testes automatizados, sem banco externo.

class MemoryStore {
  constructor() {
    this.accounts = new Map();
    this.sessions = new Map();
    this.rounds = new Map();
    this.resets = [];
    this.settings = null;
    this.spaceDevices = new Map();
    this.spaceNonces = new Set();
    this.spaceEnrollCodes = [];
    this.sequence = 0;
  }
  async init() {}
  id() { return `mem-${++this.sequence}`; }
  async createAccount(data) {
    const account = { id: this.id(), ...data };
    this.accounts.set(account.id, account);
    return { ...account };
  }
  async getAccountById(id) { const a = this.accounts.get(id); return a ? { ...a } : null; }
  async getAccountByEmail(email) {
    for (const a of this.accounts.values()) if (a.email === email) return { ...a };
    return null;
  }
  async getAccountByNicknameLower(nicknameLower) {
    for (const a of this.accounts.values()) if (a.nicknameLower === nicknameLower) return { ...a };
    return null;
  }
  async updateAccount(id, patch) {
    const a = this.accounts.get(id);
    if (!a) return null;
    Object.assign(a, patch);
    return { ...a };
  }
  async listAccounts() { return [...this.accounts.values()].map((a) => ({ ...a })); }
  async resetRanking() {
    this.rounds.clear();
    for (const a of this.accounts.values()) {
      a.bestPoints = 0; a.bestMultiplier = 0; a.roundsPlayed = 0;
    }
  }
  async createSession(data) { this.sessions.set(data.tokenHash, { ...data }); }
  async getSessionByHash(tokenHash) {
    const s = this.sessions.get(tokenHash);
    return s ? { ...s } : null;
  }
  async deleteSession(tokenHash) { this.sessions.delete(tokenHash); }
  async deleteSessionsForAccount(accountId) {
    for (const [hash, s] of this.sessions) if (s.accountId === accountId) this.sessions.delete(hash);
  }
  async createRound(data) {
    const round = { id: this.id(), ...data };
    this.rounds.set(round.id, round);
    return { ...round };
  }
  // Uma rodada ativa por conta: a trava (claim) fica na conta e a
  // checagem+reserva acontecem sem await no meio, então duas chamadas
  // simultâneas não criam duas rodadas. A trava expira pouco depois da
  // queda sorteada (+ tolerância do salto), para rodada abandonada não
  // bloquear a conta para sempre; encerrar a rodada libera na hora.
  async createRoundIfNoActive(data, nowMs) {
    const account = this.accounts.get(data.accountId);
    if (!account) return null;
    const claim = account.activeRoundClaim;
    if (claim && claim.expiresAt > nowMs) return null;
    const round = { id: this.id(), ...data };
    account.activeRoundClaim = {
      roundId: round.id,
      expiresAt: data.startedAt + data.durationMs + 2000,
    };
    this.rounds.set(round.id, round);
    return { ...round };
  }
  releaseRoundClaim(accountId, roundId) {
    const account = this.accounts.get(accountId);
    if (account && account.activeRoundClaim &&
        account.activeRoundClaim.roundId === roundId) {
      account.activeRoundClaim = null;
    }
  }
  async getRound(id) { const r = this.rounds.get(id); return r ? { ...r } : null; }
  async updateRound(id, patch) {
    const r = this.rounds.get(id);
    if (!r) return null;
    Object.assign(r, patch);
    return { ...r };
  }
  async finishRoundIfActive(id, patch) {
    const r = this.rounds.get(id);
    if (!r || r.status !== "active") return null;
    Object.assign(r, patch);
    this.releaseRoundClaim(r.accountId, r.id);
    return { ...r };
  }
  async listRounds(accountId, limit = 20) {
    return [...this.rounds.values()]
      .filter((r) => r.accountId === accountId && r.status === "finished")
      .sort((a, b) => b.finishedAt - a.finishedAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async listAllRounds() {
    return [...this.rounds.values()].filter((r) => r.status === "finished").map((r) => ({ ...r }));
  }
  async createReset(data) { this.resets.push({ id: this.id(), ...data }); }
  async getLatestReset(email) {
    const found = this.resets.filter((r) => r.email === email).sort((a, b) => b.createdAt - a.createdAt)[0];
    return found ? { ...found } : null;
  }
  async updateReset(id, patch) {
    const r = this.resets.find((item) => item.id === id);
    if (r) Object.assign(r, patch);
  }
  async deleteResets(email) { this.resets = this.resets.filter((r) => r.email !== email); }
  async getSettings() { return this.settings ? { ...this.settings } : null; }
  async saveSettings(settings) { this.settings = { ...settings }; return { ...this.settings }; }
  // Ponte por chave de dispositivo do espaço (somente chave pública aqui;
  // a privada nunca sai do servidor do espaço). Nada é apagado:
  // dispositivo revogado e código usado/substituído ficam registrados.
  async getSpaceDevice(fingerprint) {
    const d = this.spaceDevices.get(fingerprint);
    return d ? { ...d } : null;
  }
  async createSpaceDevice(data) {
    const device = { id: this.id(), ...data };
    this.spaceDevices.set(device.fingerprint, device);
    return { ...device };
  }
  async updateSpaceDevice(fingerprint, patch) {
    const d = this.spaceDevices.get(fingerprint);
    if (!d) return null;
    Object.assign(d, patch);
    return { ...d };
  }
  async claimSpaceNonce(fingerprint, nonce, timestamp) {
    const key = `${fingerprint}:${nonce}`;
    if (this.spaceNonces.has(key)) return false;
    this.spaceNonces.add(key);
    return true;
  }
  async createSpaceEnrollCode(data) {
    const code = { id: this.id(), ...data };
    this.spaceEnrollCodes.push(code);
    return { ...code };
  }
  async getLatestSpaceEnrollCode(email) {
    const found = this.spaceEnrollCodes
      .map((c, index) => ({ c, index }))
      .filter(({ c }) => c.email === email)
      .sort((a, b) => b.c.createdAt - a.c.createdAt || b.index - a.index)[0];
    return found ? { ...found.c } : null;
  }
  async countSpaceEnrollCodesSince(email, since) {
    return this.spaceEnrollCodes.filter((c) => c.email === email && c.createdAt >= since).length;
  }
  async updateSpaceEnrollCode(id, patch) {
    const c = this.spaceEnrollCodes.find((item) => item.id === id);
    if (c) Object.assign(c, patch);
  }
  async invalidateSpaceEnrollCodes(email, at) {
    for (const c of this.spaceEnrollCodes) {
      if (c.email === email && !c.usedAt && !c.supersededAt) c.supersededAt = at;
    }
  }
}

class MongoStore {
  constructor(uri, dbName = "freeaviator") {
    // Único pacote externo do backend: driver oficial do MongoDB.
    const { MongoClient } = require("mongodb");
    this.client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
    this.dbName = dbName;
  }
  async init() {
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    this.accountsCol = this.db.collection("accounts");
    this.sessionsCol = this.db.collection("sessions");
    this.roundsCol = this.db.collection("rounds");
    this.resetsCol = this.db.collection("passwordResets");
    this.settingsCol = this.db.collection("settings");
    this.spaceDevicesCol = this.db.collection("spaceDevices");
    this.spaceNoncesCol = this.db.collection("spaceNonces");
    this.spaceEnrollCodesCol = this.db.collection("spaceEnrollCodes");
    await Promise.all([
      this.accountsCol.createIndex({ email: 1 }, { unique: true }),
      this.accountsCol.createIndex({ nicknameLower: 1 }, { unique: true }),
      this.sessionsCol.createIndex({ tokenHash: 1 }, { unique: true }),
      this.sessionsCol.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.roundsCol.createIndex({ accountId: 1, finishedAt: -1 }),
      this.resetsCol.createIndex({ email: 1, createdAt: -1 }),
      this.resetsCol.createIndex({ expiresAtDate: 1 }, { expireAfterSeconds: 0 }),
      this.spaceDevicesCol.createIndex({ fingerprint: 1 }, { unique: true }),
      this.spaceNoncesCol.createIndex({ fingerprint: 1, nonce: 1 }, { unique: true }),
      this.spaceEnrollCodesCol.createIndex({ email: 1, createdAt: -1 }),
    ]);
  }
  map(doc) {
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return { id: String(_id), ...rest };
  }
  oid(id) {
    const { ObjectId } = require("mongodb");
    try { return new ObjectId(id); } catch { return null; }
  }
  async createAccount(data) {
    const result = await this.accountsCol.insertOne({ ...data });
    return this.getAccountById(String(result.insertedId));
  }
  async getAccountById(id) {
    const oid = this.oid(id);
    return oid ? this.map(await this.accountsCol.findOne({ _id: oid })) : null;
  }
  async getAccountByEmail(email) { return this.map(await this.accountsCol.findOne({ email })); }
  async getAccountByNicknameLower(nicknameLower) {
    return this.map(await this.accountsCol.findOne({ nicknameLower }));
  }
  async updateAccount(id, patch) {
    const oid = this.oid(id);
    if (!oid) return null;
    await this.accountsCol.updateOne({ _id: oid }, { $set: patch });
    return this.getAccountById(id);
  }
  async listAccounts() {
    return (await this.accountsCol.find({}).toArray()).map((d) => this.map(d));
  }
  async resetRanking() {
    await this.roundsCol.deleteMany({});
    await this.accountsCol.updateMany({}, { $set: { bestPoints: 0, bestMultiplier: 0, roundsPlayed: 0 } });
  }
  async createSession(data) {
    await this.sessionsCol.insertOne({ ...data, expiresAt: new Date(data.expiresAt) });
  }
  async getSessionByHash(tokenHash) {
    const doc = await this.sessionsCol.findOne({ tokenHash });
    if (!doc) return null;
    const mapped = this.map(doc);
    mapped.expiresAt = new Date(doc.expiresAt).getTime();
    return mapped;
  }
  async deleteSession(tokenHash) { await this.sessionsCol.deleteOne({ tokenHash }); }
  async deleteSessionsForAccount(accountId) { await this.sessionsCol.deleteMany({ accountId }); }
  async createRound(data) {
    const result = await this.roundsCol.insertOne({ ...data });
    return this.getRound(String(result.insertedId));
  }
  // Uma rodada ativa por conta (ver MemoryStore): reserva atômica da
  // trava na conta via findOneAndUpdate condicional — só uma chamada
  // simultânea vence. A rodada nasce com o id já reservado; se a
  // inserção falhar, a trava é liberada.
  async createRoundIfNoActive(data, nowMs) {
    const accountOid = this.oid(data.accountId);
    if (!accountOid) return null;
    const { ObjectId } = require("mongodb");
    const roundOid = new ObjectId();
    const claim = {
      roundId: String(roundOid),
      expiresAt: data.startedAt + data.durationMs + 2000,
    };
    const reserved = await this.accountsCol.findOneAndUpdate(
      {
        _id: accountOid,
        $or: [
          { activeRoundClaim: { $exists: false } },
          { activeRoundClaim: null },
          { "activeRoundClaim.expiresAt": { $lte: nowMs } },
        ],
      },
      { $set: { activeRoundClaim: claim } },
      { returnDocument: "after" },
    );
    if (!reserved) return null;
    try {
      await this.roundsCol.insertOne({ _id: roundOid, ...data });
    } catch (error) {
      await this.releaseRoundClaim(data.accountId, claim.roundId);
      throw error;
    }
    return this.getRound(claim.roundId);
  }
  async releaseRoundClaim(accountId, roundId) {
    const accountOid = this.oid(accountId);
    if (!accountOid) return;
    await this.accountsCol.updateOne(
      { _id: accountOid, "activeRoundClaim.roundId": roundId },
      { $set: { activeRoundClaim: null } },
    );
  }
  async getRound(id) {
    const oid = this.oid(id);
    return oid ? this.map(await this.roundsCol.findOne({ _id: oid })) : null;
  }
  async updateRound(id, patch) {
    const oid = this.oid(id);
    if (!oid) return null;
    await this.roundsCol.updateOne({ _id: oid }, { $set: patch });
    return this.getRound(id);
  }
  async finishRoundIfActive(id, patch) {
    const oid = this.oid(id);
    if (!oid) return null;
    const result = await this.roundsCol.findOneAndUpdate(
      { _id: oid, status: "active" },
      { $set: patch },
      { returnDocument: "after" },
    );
    const finished = this.map(result);
    if (finished) await this.releaseRoundClaim(finished.accountId, finished.id);
    return finished;
  }
  async listRounds(accountId, limit = 20) {
    const docs = await this.roundsCol
      .find({ accountId, status: "finished" })
      .sort({ finishedAt: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => this.map(d));
  }
  async listAllRounds() {
    const docs = await this.roundsCol.find({ status: "finished" }).toArray();
    return docs.map((d) => this.map(d));
  }
  async createReset(data) {
    await this.resetsCol.insertOne({ ...data, expiresAtDate: new Date(data.expiresAt) });
  }
  async getLatestReset(email) {
    const doc = await this.resetsCol.find({ email }).sort({ createdAt: -1 }).limit(1).next();
    return this.map(doc);
  }
  async updateReset(id, patch) {
    const oid = this.oid(id);
    if (oid) await this.resetsCol.updateOne({ _id: oid }, { $set: patch });
  }
  async deleteResets(email) { await this.resetsCol.deleteMany({ email }); }
  async getSettings() {
    const doc = await this.settingsCol.findOne({ _id: "game" });
    return doc ? this.map(doc) : null;
  }
  async saveSettings(settings) {
    await this.settingsCol.updateOne({ _id: "game" }, { $set: settings }, { upsert: true });
    return this.getSettings();
  }
  // Ponte por chave de dispositivo do espaço (ver MemoryStore).
  async getSpaceDevice(fingerprint) {
    return this.map(await this.spaceDevicesCol.findOne({ fingerprint }));
  }
  async createSpaceDevice(data) {
    const result = await this.spaceDevicesCol.insertOne({ ...data });
    return this.map(await this.spaceDevicesCol.findOne({ _id: result.insertedId }));
  }
  async updateSpaceDevice(fingerprint, patch) {
    await this.spaceDevicesCol.updateOne({ fingerprint }, { $set: patch });
    return this.getSpaceDevice(fingerprint);
  }
  async claimSpaceNonce(fingerprint, nonce, timestamp) {
    try {
      await this.spaceNoncesCol.insertOne({ fingerprint, nonce, timestamp, claimedAt: Date.now() });
      return true;
    } catch (error) {
      if (error && error.code === 11000) return false;
      throw error;
    }
  }
  async createSpaceEnrollCode(data) {
    const result = await this.spaceEnrollCodesCol.insertOne({ ...data });
    return this.map(await this.spaceEnrollCodesCol.findOne({ _id: result.insertedId }));
  }
  async getLatestSpaceEnrollCode(email) {
    const doc = await this.spaceEnrollCodesCol
      .find({ email }).sort({ createdAt: -1, _id: -1 }).limit(1).next();
    return this.map(doc);
  }
  async countSpaceEnrollCodesSince(email, since) {
    return this.spaceEnrollCodesCol.countDocuments({ email, createdAt: { $gte: since } });
  }
  async updateSpaceEnrollCode(id, patch) {
    const oid = this.oid(id);
    if (oid) await this.spaceEnrollCodesCol.updateOne({ _id: oid }, { $set: patch });
  }
  async invalidateSpaceEnrollCodes(email, at) {
    await this.spaceEnrollCodesCol.updateMany(
      { email, usedAt: null, supersededAt: null },
      { $set: { supersededAt: at } },
    );
  }
}

module.exports = { MemoryStore, MongoStore };
