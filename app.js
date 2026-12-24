"use strict";

// Versão pública do GitHub Pages: jogável sem cadastro, recorde local.
// A versão completa, com conta, ranking online e gestor, valida tudo no servidor.

const botao = document.getElementById("acao");
const multiplicadorEl = document.getElementById("multiplicador");
const estadoEl = document.getElementById("estado");
const aviaoEl = document.getElementById("aviao");
const paraquedistaEl = document.getElementById("paraquedista");
const recordeEl = document.getElementById("recorde");
const historicoEl = document.getElementById("historico");

const CHAVE_RECORDE = "freeaviator-recorde";
const CHAVE_HISTORICO = "freeaviator-historico";
const PONTOS_POR_X = 100;
const VELOCIDADE = 0.16; // voo lento: 2,00x por volta de 4,3 segundos

let voando = false;
let inicio = 0;
let quedaEm = 0;
let animacao = 0;
let historico = lerHistorico();

function lerHistorico() {
  try {
    const dados = JSON.parse(localStorage.getItem(CHAVE_HISTORICO) || "[]");
    return Array.isArray(dados) ? dados.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function recorde() {
  return Number(localStorage.getItem(CHAVE_RECORDE) || 0);
}

function mostrarRecorde() {
  recordeEl.textContent = `${recorde()} pontos`;
}

function mostrarHistorico() {
  historicoEl.replaceChildren();
  if (!historico.length) {
    const item = document.createElement("li");
    item.textContent = "Nenhuma rodada ainda. Boa decolagem!";
    historicoEl.append(item);
    return;
  }
  for (const rodada of historico) {
    const item = document.createElement("li");
    item.textContent = rodada.pontos > 0
      ? `Pulou em ${rodada.multiplicador.toFixed(2).replace(".", ",")}x e garantiu ${rodada.pontos} pontos.`
      : `O avião caiu em ${rodada.multiplicador.toFixed(2).replace(".", ",")}x sem salto: 0 pontos.`;
    historicoEl.append(item);
  }
}

function sortearQueda() {
  // Quedas menos frequentes: distribuição deslocada para multiplicadores
  // maiores, com poucas quedas muito baixas e ainda assim variação.
  const aleatorio = Math.max(Math.random(), 0.0001);
  const multiplicadorQueda = 1.18 + Math.pow(-Math.log(1 - aleatorio), 1.35) * 1.9;
  return Math.log(multiplicadorQueda) / VELOCIDADE;
}

function multiplicadorAtual(agora) {
  return Math.exp(((agora - inicio) / 1000) * VELOCIDADE);
}

function desenharAviao(multiplicador) {
  const progresso = Math.min(Math.log(multiplicador) / Math.log(14), 1);
  const x = progresso * Math.min(window.innerWidth * 0.48, 420);
  const y = -progresso * 150 + Math.sin(performance.now() / 280) * 5;
  aviaoEl.style.transform = `translate(${x}px, ${y}px) rotate(${-progresso * 10}deg)`;
}

function encerrarRodada(pontos, multiplicador, pulou) {
  voando = false;
  cancelAnimationFrame(animacao);
  botao.textContent = "Decolar de novo";
  botao.classList.remove("pular");
  multiplicadorEl.textContent = `${pontos} pontos`;
  estadoEl.textContent = pulou
    ? `Você pulou em ${multiplicador.toFixed(2).replace(".", ",")}x e garantiu ${pontos} pontos.`
    : `O avião caiu em ${multiplicador.toFixed(2).replace(".", ",")}x. Rodada de 0 pontos, recorde mantido.`;

  historico = [{ pontos, multiplicador }, ...historico].slice(0, 8);
  localStorage.setItem(CHAVE_HISTORICO, JSON.stringify(historico));
  if (pontos > recorde()) localStorage.setItem(CHAVE_RECORDE, String(pontos));
  mostrarRecorde();
  mostrarHistorico();
}

function animarSalto() {
  const ceu = aviaoEl.parentElement.getBoundingClientRect();
  const aviao = aviaoEl.getBoundingClientRect();
  paraquedistaEl.classList.remove("oculto");
  const xInicial = aviao.left - ceu.left + aviao.width * 0.35;
  const yInicial = aviao.top - ceu.top + 10;
  const comeco = performance.now();

  function passo(agora) {
    const segundos = (agora - comeco) / 1000;
    const descida = Math.min(segundos * 95, ceu.height - yInicial - 190);
    const balanco = Math.sin(segundos * 2.4) * 18;
    paraquedistaEl.style.transform =
      `translate(${xInicial + balanco}px, ${yInicial + descida}px) rotate(${Math.sin(segundos * 2.4) * 5}deg)`;
    if (segundos < 3.2) requestAnimationFrame(passo);
  }
  requestAnimationFrame(passo);
}

function quadro(agora) {
  if (!voando) return;
  const segundos = (agora - inicio) / 1000;
  const multiplicador = multiplicadorAtual(agora);
  const pontos = Math.floor(multiplicador * PONTOS_POR_X);
  multiplicadorEl.textContent = `${multiplicador.toFixed(2).replace(".", ",")}x · ${pontos} pontos`;
  botao.textContent = `Pular e garantir ${pontos} pontos`;
  desenharAviao(multiplicador);

  if (segundos >= quedaEm) {
    aviaoEl.style.transform += " rotate(38deg) translateY(90px)";
    encerrarRodada(0, Math.exp(quedaEm * VELOCIDADE), false);
    return;
  }
  animacao = requestAnimationFrame(quadro);
}

function decolar() {
  voando = true;
  inicio = performance.now();
  quedaEm = sortearQueda();
  paraquedistaEl.classList.add("oculto");
  aviaoEl.style.transform = "";
  botao.classList.add("pular");
  estadoEl.textContent = "Voando... pule de paraquedas antes da queda!";
  animacao = requestAnimationFrame(quadro);
}

function pular() {
  const agora = performance.now();
  const segundos = (agora - inicio) / 1000;
  if (segundos >= quedaEm) {
    encerrarRodada(0, Math.exp(quedaEm * VELOCIDADE), false);
    return;
  }
  const multiplicador = multiplicadorAtual(agora);
  const pontos = Math.floor(multiplicador * PONTOS_POR_X);
  animarSalto();
  desenharAviao(Math.min(multiplicador * 2.2, 14));
  encerrarRodada(pontos, multiplicador, true);
}

botao.addEventListener("click", () => (voando ? pular() : decolar()));
mostrarRecorde();
mostrarHistorico();
