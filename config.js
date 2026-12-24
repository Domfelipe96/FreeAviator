"use strict";

// URL pública do backend no Render (sem segredos aqui).
// API_CONFIGURED só vira true quando o serviço freeaviator-api estiver
// criado e respondendo; até lá a página avisa que o cadastro está sendo
// ativado e não permite jogar sem cadastro.
window.FREEAVIATOR_CONFIG = {
  API_URL: "https://freeaviator-api.onrender.com",
  API_CONFIGURED: false,
};
