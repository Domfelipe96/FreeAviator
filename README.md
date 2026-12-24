# FreeAviator

Jogo gratuito estilo aviator, criado por Felipe Domiciano de Menezes, em que o
multiplicador do avião gera **pontos para ranking** — sem dinheiro, sem
prêmios, sem depósito e sem prejuízo para o jogador.

## Como funciona

- Todo mundo começa com **0 pontos** a cada rodada.
- Ao apertar **Decolar**, o botão muda para **Pular** durante o voo.
- Pular de paraquedas antes da queda garante os pontos do multiplicador do
  momento do salto (**1,00x = 100 pontos**).
- Se não pular e o avião cair, a rodada vale **0** — o recorde já salvo
  continua.
- O ranking salva automaticamente a maior pontuação de cada pessoa.
- Ranking geral e ranking entre amigos, rodadas individuais e histórico da
  melhor pontuação por pessoa.
- Conta com login e cadastro antes do jogo; ranking, histórico e recorde
  ficam ligados à conta.
- Acesso de gestor com configurações do jogo (velocidade do voo, frequência
  das quedas, pontos por 1,00x, pausa para manutenção e ranking).
- Visual com aviãozinho vermelho sobre fundo preto, com arte própria.

## Estado do projeto

A versão pública jogável está no GitHub Pages:
https://domfelipe96.github.io/FreeAviator/

Ela roda sem cadastro, com recorde salvo no aparelho. A versão completa,
com conta, ranking online, amigos e configurações do gestor, vive no espaço
**FreeAviator** do Muse, com abas Jogar, Ranking, Projeto e Gestão.
Este repositório segue o padrão dos outros projetos do Felipe (Leaf Tech,
Football Predict e DevFelipe): site publicado direto da `main`.

## Segurança

- Repositório público para o GitHub Pages, sem nenhum segredo no código;
  escrita restrita ao dono.
- Nenhum segredo neste repositório: senhas, chaves de API e tokens ficam
  somente em configuração secreta do servidor (ver `.env.example`).
- Senhas de jogadores guardadas só como hash com salt no servidor; sessões e
  códigos de recuperação também só como hash, com expiração.
- Queda da rodada sorteada e validada no servidor, sem revelar ao cliente
  quando ela acontece.
- Detalhes em [SECURITY.md](SECURITY.md) e em
  [docs/arquitetura-e-seguranca.md](docs/arquitetura-e-seguranca.md).

## Documentação

- [Regras do jogo](docs/regras-do-jogo.md)
- [Arquitetura e segurança](docs/arquitetura-e-seguranca.md)
- [Como contribuir](CONTRIBUTING.md)

## Licença

Projeto pessoal, todos os direitos reservados. Nenhuma parte pode ser
copiada ou reutilizada sem autorização do autor.
