"use strict";

// FreeAviator no GitHub Pages: somente com cadastro.
// Conta, ranking, histórico, gestor e rodadas são validados no backend.

const config = window.FREEAVIATOR_CONFIG || {};
const API_URL = String(config.API_URL || "").replace(/\/$/, "");
const API_CONFIGURED = config.API_CONFIGURED === true && API_URL.startsWith("https://");
const TOKEN_KEY = "freeaviator-session-token";

const $ = (id) => document.getElementById(id);
const avisoApi = $("avisoApi");
const mensagem = $("mensagem");
let token = localStorage.getItem(TOKEN_KEY) || "";
let estado = null;
let voando = false;
let rodadaId = null;
let inicioLocal = 0;
let velocidade = 0.11;
let pontosPorX = 100;
let animacao = 0;
let consultaQueda = 0;
let rankingAmigos = false;
let recordeAnterior = null;

function mostrarMensagem(texto, erro = true) {
  mensagem.textContent = texto;
  mensagem.classList.toggle("oculto", !texto);
  mensagem.classList.toggle("sucesso", !erro);
}

async function api(path, options = {}) {
  if (!API_CONFIGURED) {
    throw new Error("O cadastro está sendo ativado. Volte em breve para criar sua conta e jogar.");
  }
  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new Error("Não foi possível falar com o servidor do jogo. Tente novamente em instantes.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) {
    throw new Error(data.message || "Algo deu errado. Tente novamente.");
  }
  return data;
}

function formatarMultiplicador(valor) {
  return `${Number(valor).toFixed(2).replace(".", ",")}x`;
}

function aplicarEstado(data) {
  if (data.token) {
    token = data.token;
    localStorage.setItem(TOKEN_KEY, token);
  }
  if (data.me && data.ranking) estado = data;
  else if (data.me && estado) estado.me = data.me;
  if (!estado) return;
  $("autenticacao").classList.add("oculto");
  $("jogo").classList.remove("oculto");
  $("recordeCaixa").classList.remove("oculto");
  $("jogadorNome").textContent = estado.me.nickname;
  $("seloGestor").classList.toggle("oculto", estado.me.role !== "manager");
  $("recorde").textContent = estado.me.bestPoints.toLocaleString("pt-BR");
  recordeAnterior = estado.me.bestPoints;
  $("statRodadas").textContent = (estado.me.roundsPlayed || 0).toLocaleString("pt-BR");
  const ultima = estado.history && estado.history[0];
  $("statUltima").textContent = ultima ? `${ultima.points.toLocaleString("pt-BR")} pts` : "—";
  pontosPorX = estado.settings.pointsPerX;
  $("regraPontos").textContent =
    `Cada rodada começa em 0 pontos. Decolou, o botão vira Pular: pule de paraquedas antes da queda para garantir os pontos — se cair sem pular, a rodada vale 0. ` +
    `1,00x = ${pontosPorX.toLocaleString("pt-BR")} pontos · 2,50x = ${Math.floor(2.5 * pontosPorX).toLocaleString("pt-BR")} pontos · 10x = ${(10 * pontosPorX).toLocaleString("pt-BR")} pontos.`;
  if (estado.settings.maintenance) {
    $("estado").textContent = estado.settings.maintenanceMessage || "Jogo pausado para manutenção.";
  }
  const podeGestao = estado.me.role === "manager" || estado.me.canActivateManager;
  $("abaGestao").classList.toggle("oculto", !podeGestao);
  $("ativarGestorCaixa").classList.toggle("oculto", estado.me.role === "manager");
  $("configuracoesGestor").classList.toggle("oculto", estado.me.role !== "manager");
  renderHistorico();
  renderRanking();
  if (estado.me.role === "manager") carregarGestao().catch(() => {});
}

function renderHistorico() {
  const lista = $("historico");
  lista.replaceChildren();
  if (!estado.history.length) {
    const item = document.createElement("li");
    item.className = "historicoVazio";
    item.textContent = "Nenhuma rodada ainda. Boa decolagem!";
    lista.append(item);
    return;
  }
  let recordeMarcado = false;
  for (const rodada of estado.history) {
    const item = document.createElement("li");
    const selo = document.createElement("span");
    selo.className = `selo ${rodada.jumped ? "seloPulou" : "seloCaiu"}`;
    selo.textContent = rodada.jumped ? "Pulou" : "Caiu";
    item.append(selo);
    if (!recordeMarcado && rodada.jumped && rodada.points > 0 &&
        rodada.points === estado.me.bestPoints) {
      const seloRecorde = document.createElement("span");
      seloRecorde.className = "selo seloRecorde";
      seloRecorde.textContent = "Recorde";
      item.append(seloRecorde);
      recordeMarcado = true;
    }
    const texto = document.createElement("span");
    texto.textContent = formatarMultiplicador(rodada.multiplier);
    item.append(texto);
    const pts = document.createElement("span");
    pts.className = "pts";
    pts.textContent = `${rodada.points.toLocaleString("pt-BR")} pts`;
    item.append(pts);
    if (rodada.finishedAt) {
      const data = document.createElement("span");
      data.className = "data";
      data.textContent = new Date(rodada.finishedAt).toLocaleString("pt-BR", {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
      });
      item.append(data);
    }
    lista.append(item);
  }
}

function renderRanking() {
  const lista = $("ranking");
  lista.replaceChildren();
  const itens = estado.ranking.filter((item) => !rankingAmigos || item.isFriend || item.isMe);
  if (!itens.length) {
    const item = document.createElement("li");
    item.textContent = rankingAmigos ? "Marque amigos com a estrela para ver o ranking entre amigos." : "Ninguém pontuou ainda.";
    lista.append(item);
    return;
  }
  for (const jogador of itens) {
    const item = document.createElement("li");
    const texto = document.createElement("span");
    texto.textContent = `${jogador.nickname}${jogador.isMe ? " (você)" : ""} — ${jogador.bestPoints} pontos (${formatarMultiplicador(jogador.bestMultiplier)})`;
    item.append(texto);
    if (!jogador.isMe) {
      const estrela = document.createElement("button");
      estrela.type = "button";
      estrela.className = "estrela";
      estrela.textContent = jogador.isFriend ? "★" : "☆";
      estrela.setAttribute("aria-label", `${jogador.isFriend ? "Desmarcar" : "Marcar"} ${jogador.nickname} como amigo`);
      estrela.addEventListener("click", async () => {
        try {
          aplicarEstado(await api("/api/friends/toggle", {
            method: "POST",
            body: { nickname: jogador.nickname },
          }));
        } catch (error) { mostrarMensagem(error.message); }
      });
      item.append(estrela);
    }
    lista.append(item);
  }
}

async function carregarGestao() {
  const data = await api("/api/manager/overview");
  $("configVelocidade").value = data.settings.speed;
  $("configQuedas").value = data.settings.crashFrequency;
  $("configPontos").value = data.settings.pointsPerX;
  $("configManutencao").checked = data.settings.maintenance;
  $("configMensagem").value = data.settings.maintenanceMessage || "";
  $("statusRecuperacao").textContent = data.recoveryAvailable
    ? "Recuperação de senha por e-mail: ativa."
    : "Recuperação de senha por e-mail: aguardando configuração da Brevo no servidor.";
  const caixa = $("listaContas");
  caixa.replaceChildren();
  for (const conta of data.accounts) {
    const linha = document.createElement("p");
    linha.textContent = `${conta.nickname} · ${conta.email} · ${conta.role === "manager" ? "Gestor" : "Jogador"} · recorde ${conta.bestPoints} · ${conta.roundsPlayed} rodadas`;
    caixa.append(linha);
  }
}

function mostrarAuth(qual) {
  for (const id of ["formEntrar", "formCriar", "formRecuperar", "formNovaSenha"]) {
    $(id).classList.toggle("oculto", id !== qual);
  }
  document.querySelectorAll("[data-auth-tab]").forEach((aba) => {
    aba.classList.toggle("ativa",
      (aba.dataset.authTab === "entrar" && qual === "formEntrar") ||
      (aba.dataset.authTab === "criar" && qual === "formCriar"));
  });
}

document.querySelectorAll("[data-auth-tab]").forEach((aba) => {
  aba.addEventListener("click", () => mostrarAuth(aba.dataset.authTab === "criar" ? "formCriar" : "formEntrar"));
});
document.querySelectorAll(".mostrarSenha").forEach((botao) => {
  botao.addEventListener("click", () => {
    const campo = $(botao.dataset.target);
    campo.type = campo.type === "password" ? "text" : "password";
    botao.textContent = campo.type === "password" ? "Mostrar" : "Ocultar";
  });
});
$("abrirRecuperacao").addEventListener("click", () => mostrarAuth("formRecuperar"));
document.querySelectorAll(".voltarEntrar").forEach((botao) =>
  botao.addEventListener("click", () => mostrarAuth("formEntrar")));

async function enviarFormulario(event, acao) {
  event.preventDefault();
  mostrarMensagem("");
  try { await acao(); } catch (error) { mostrarMensagem(error.message); }
}

$("formEntrar").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  aplicarEstado(await api("/api/login", {
    method: "POST",
    body: { email: $("entrarEmail").value, password: $("entrarSenha").value },
  }));
  mostrarMensagem(`Bem-vindo de volta, ${estado.me.nickname}!`, false);
}));

$("formCriar").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  if ($("criarSenha").value !== $("criarSenhaConfirmacao").value) {
    throw new Error("As senhas não conferem.");
  }
  aplicarEstado(await api("/api/register", {
    method: "POST",
    body: {
      nickname: $("criarApelido").value,
      email: $("criarEmail").value,
      password: $("criarSenha").value,
    },
  }));
  mostrarMensagem(`Conta criada. Boa decolagem, ${estado.me.nickname}!`, false);
}));

let emailRecuperacao = "";
$("formRecuperar").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  emailRecuperacao = $("recuperarEmail").value;
  const data = await api("/api/password-reset/request", {
    method: "POST",
    body: { email: emailRecuperacao },
  });
  mostrarAuth("formNovaSenha");
  mostrarMensagem(data.message, false);
}));

$("formNovaSenha").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  if ($("novaSenha").value !== $("novaSenhaConfirmacao").value) {
    throw new Error("As senhas não conferem.");
  }
  const data = await api("/api/password-reset/confirm", {
    method: "POST",
    body: {
      email: emailRecuperacao,
      code: $("codigoRecuperacao").value,
      password: $("novaSenha").value,
    },
  });
  mostrarAuth("formEntrar");
  mostrarMensagem(data.message, false);
}));

document.querySelectorAll("[data-tab]").forEach((aba) => {
  aba.addEventListener("click", () => {
    document.querySelectorAll("[data-tab]").forEach((item) =>
      item.classList.toggle("ativa", item === aba));
    $("painelJogar").classList.toggle("oculto", aba.dataset.tab !== "jogar");
    $("painelRanking").classList.toggle("oculto", aba.dataset.tab !== "ranking");
    $("painelGestao").classList.toggle("oculto", aba.dataset.tab !== "gestao");
  });
});

$("rankingGeralBtn").addEventListener("click", () => {
  rankingAmigos = false;
  $("rankingGeralBtn").classList.add("ativa");
  $("rankingAmigosBtn").classList.remove("ativa");
  renderRanking();
});
$("rankingAmigosBtn").addEventListener("click", () => {
  rankingAmigos = true;
  $("rankingAmigosBtn").classList.add("ativa");
  $("rankingGeralBtn").classList.remove("ativa");
  renderRanking();
});

$("sair").addEventListener("click", async () => {
  try { await api("/api/logout", { method: "POST", body: {} }); } catch { /* sessão local sai de qualquer forma */ }
  token = "";
  estado = null;
  recordeAnterior = null;
  localStorage.removeItem(TOKEN_KEY);
  palcoParado();
  $("jogo").classList.add("oculto");
  $("recordeCaixa").classList.add("oculto");
  $("autenticacao").classList.remove("oculto");
  mostrarAuth("formEntrar");
});

$("formAtivarGestor").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  aplicarEstado(await api("/api/manager/activate", {
    method: "POST",
    body: { activationCode: $("codigoAtivacao").value },
  }));
  mostrarMensagem("Acesso de gestor ativado.", false);
}));

$("formConfiguracoes").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  await api("/api/manager/settings", {
    method: "POST",
    body: {
      speed: $("configVelocidade").value,
      crashFrequency: $("configQuedas").value,
      pointsPerX: Number($("configPontos").value),
      maintenance: $("configManutencao").checked,
      maintenanceMessage: $("configMensagem").value,
    },
  });
  aplicarEstado(await api("/api/state"));
  mostrarMensagem("Configurações salvas para as próximas rodadas.", false);
}));

$("formZerar").addEventListener("submit", (event) => enviarFormulario(event, async () => {
  const data = await api("/api/manager/reset-ranking", {
    method: "POST",
    body: { confirmation: $("confirmacaoZerar").value },
  });
  aplicarEstado(await api("/api/state"));
  mostrarMensagem(data.message, false);
}));

function posicaoAviao(multiplicador) {
  const frac = Math.min(1.35, Math.log(Math.max(multiplicador, 1)) / Math.log(12));
  return {
    x: 66 + 262 * Math.pow(frac, 0.8),
    y: 232 - 172 * Math.min(frac, 1.05),
  };
}

function desenharAviao(multiplicador, angulo = -16, deslocaY = 0) {
  const { x, y } = posicaoAviao(multiplicador);
  $("aviao").setAttribute("transform", `translate(${x} ${y + deslocaY}) rotate(${angulo})`);
  const controleX = 66 + 0.55 * (x - 66);
  const curva = `M66 232 Q${controleX} 226 ${x} ${y}`;
  const mostrarRastro = multiplicador > 1.01;
  $("rastroLinha").setAttribute("d", mostrarRastro ? curva : "");
  $("rastroArea").setAttribute("d", mostrarRastro ? `${curva} L${x} 262 L66 262 Z` : "");
  return { x, y };
}

function palcoParado() {
  desenharAviao(1, -4);
  $("explosao").classList.add("oculto");
  $("paraquedista").classList.add("oculto");
  $("multiplicador").textContent = "1,00x";
  $("multiplicador").className = "multiplicador";
  $("estado").textContent = "0 pontos nesta rodada";
  $("seloResultado").classList.add("oculto");
}

function animarSalto() {
  const paraquedista = $("paraquedista");
  const ceu = $("palco").getBoundingClientRect();
  const aviao = $("aviao").getBoundingClientRect();
  paraquedista.classList.remove("oculto");
  const xInicial = aviao.left - ceu.left + aviao.width * 0.35;
  const yInicial = aviao.top - ceu.top + 10;
  const comeco = performance.now();
  function passo(agora) {
    const segundos = (agora - comeco) / 1000;
    const descida = Math.min(segundos * 70, Math.max(ceu.height - yInicial - 110, 30));
    const balanco = Math.sin(segundos * 2.4) * 18;
    paraquedista.style.transform =
      `translate(${xInicial + balanco}px, ${yInicial + descida}px) rotate(${Math.sin(segundos * 2.4) * 5}deg)`;
    if (segundos < 3.2) requestAnimationFrame(passo);
  }
  requestAnimationFrame(passo);
}

function encerrarNaTela(data) {
  voando = false;
  rodadaId = null;
  cancelAnimationFrame(animacao);
  clearInterval(consultaQueda);
  const botao = $("acao");
  botao.textContent = "Decolar";
  botao.classList.remove("pular");
  botao.disabled = false;
  if (data.round) {
    const caiu = data.crashed || data.status === "crashed";
    $("multiplicador").textContent = formatarMultiplicador(data.round.multiplier);
    $("multiplicador").className = `multiplicador ${caiu ? "caiu" : "pulou"}`;
    $("estado").textContent = caiu
      ? "0 pontos nesta rodada"
      : `${data.round.points.toLocaleString("pt-BR")} pontos garantidos`;
    const selo = $("seloResultado");
    selo.textContent = caiu ? "Caiu!" : "Pulou!";
    selo.className = `seloResultado ${caiu ? "caiu" : "pulou"}`;
    $("resultadoTitulo").textContent = caiu
      ? `O avião caiu em ${formatarMultiplicador(data.round.multiplier)}. Rodada de 0 pontos, recorde mantido.`
      : `Você pulou em ${formatarMultiplicador(data.round.multiplier)} e garantiu ${data.round.points.toLocaleString("pt-BR")} pontos.`;
    const novoRecorde = !caiu && recordeAnterior !== null &&
      data.round.points > recordeAnterior;
    $("resultadoRecorde").classList.toggle("oculto", !novoRecorde);
    $("resultadoRodada").classList.remove("oculto");
    if (caiu) {
      const { x, y } = desenharAviao(data.round.multiplier, 34, 16);
      const explosao = $("explosao");
      explosao.setAttribute("transform", `translate(${x} ${y + 16})`);
      explosao.classList.remove("oculto");
      const palco = $("palco");
      palco.classList.remove("treme");
      void palco.offsetWidth;
      palco.classList.add("treme");
    } else {
      desenharAviao(data.round.multiplier, -8);
    }
  }
  aplicarEstado(data);
  // Ranking/histórico atualizam em segundo plano, sem travar o fim da rodada.
  api("/api/state").then(aplicarEstado).catch(() => {});
}

function quadro(agora) {
  if (!voando) return;
  const multiplicador = Math.exp(((agora - inicioLocal) / 1000) * velocidade);
  const pontos = Math.floor(multiplicador * pontosPorX);
  $("multiplicador").textContent = formatarMultiplicador(multiplicador);
  $("estado").textContent = `${pontos.toLocaleString("pt-BR")} pontos se pular agora`;
  $("acao").textContent = `Pular · ${pontos.toLocaleString("pt-BR")} pontos`;
  desenharAviao(multiplicador);
  animacao = requestAnimationFrame(quadro);
}

async function decolar() {
  const pedidoEm = performance.now();
  const data = await api("/api/rounds/start", { method: "POST", body: {} });
  rodadaId = data.roundId;
  velocidade = data.speed;
  pontosPorX = data.pointsPerX;
  // Compensa metade do tempo de rede para a tela acompanhar o relógio do servidor.
  inicioLocal = performance.now() - (performance.now() - pedidoEm) / 2;
  voando = true;
  $("paraquedista").classList.add("oculto");
  $("explosao").classList.add("oculto");
  $("resultadoRodada").classList.add("oculto");
  $("seloResultado").classList.add("oculto");
  $("multiplicador").className = "multiplicador";
  $("multiplicador").textContent = "1,00x";
  desenharAviao(1, -16);
  $("acao").classList.add("pular");
  $("acao").textContent = "Pular · 0 pontos";
  $("estado").textContent = "0 pontos se pular agora";
  animacao = requestAnimationFrame(quadro);
  const rodadaConsultada = rodadaId;
  consultaQueda = setInterval(async () => {
    if (!voando || rodadaId !== rodadaConsultada) return;
    try {
      const estadoRodada = await api(`/api/rounds/state?roundId=${encodeURIComponent(rodadaConsultada)}`);
      // Ignora resposta atrasada se o salto já encerrou esta rodada.
      if (!voando || rodadaId !== rodadaConsultada) return;
      if (estadoRodada.status === "crashed") {
        encerrarNaTela(estadoRodada);
      }
    } catch { /* a próxima consulta tenta de novo */ }
  }, 600);
}

async function pular() {
  // Resposta visual imediata: o boneco salta no toque, sem esperar a rede.
  // O servidor continua sendo quem valida tempo, queda e pontos.
  const rodadaAtual = rodadaId;
  const apertadoEmMs = Math.round(performance.now() - inicioLocal);
  const multiplicadorToque = Math.exp((apertadoEmMs / 1000) * velocidade);
  const pontosToque = Math.floor(multiplicadorToque * pontosPorX);
  voando = false;
  clearInterval(consultaQueda);
  cancelAnimationFrame(animacao);
  animarSalto();
  desenharAviao(multiplicadorToque, -8);
  $("multiplicador").textContent = formatarMultiplicador(multiplicadorToque);
  $("multiplicador").className = "multiplicador pulou";
  $("estado").textContent =
    `Saltou de paraquedas · ${pontosToque.toLocaleString("pt-BR")} pontos · confirmando…`;
  const selo = $("seloResultado");
  selo.textContent = "Pulou!";
  selo.className = "seloResultado pulou";
  const data = await api("/api/rounds/jump", {
    method: "POST",
    body: { roundId: rodadaAtual, pressedElapsedMs: apertadoEmMs },
  });
  if (data.crashed) $("paraquedista").classList.add("oculto");
  encerrarNaTela(data);
}

let acaoEmAndamento = false;
async function acionarBotao() {
  if (acaoEmAndamento) return;
  acaoEmAndamento = true;
  mostrarMensagem("");
  $("acao").disabled = true;
  try {
    if (voando) await pular(); else await decolar();
    if (voando) $("acao").disabled = false;
  } catch (error) {
    $("acao").disabled = false;
    mostrarMensagem(error.message);
  } finally {
    acaoEmAndamento = false;
  }
}
// pointerdown responde no toque, sem esperar o clique completo no celular.
$("acao").addEventListener("pointerdown", (event) => {
  event.preventDefault();
  acionarBotao();
});

async function iniciar() {
  if (!API_CONFIGURED) {
    avisoApi.textContent =
      "Cadastro sendo ativado: o servidor do jogo ainda está sendo ligado. " +
      "Por enquanto não dá para jogar sem cadastro — volte em breve para criar sua conta.";
    avisoApi.classList.remove("oculto");
    document.querySelectorAll("#autenticacao button, #autenticacao input")
      .forEach((elemento) => { elemento.disabled = true; });
    return;
  }
  if (!token) return;
  try {
    aplicarEstado(await api("/api/state"));
  } catch {
    token = "";
    localStorage.removeItem(TOKEN_KEY);
  }
}

iniciar();
