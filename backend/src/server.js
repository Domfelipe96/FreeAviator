"use strict";

const { createApp } = require("./app");
const { MongoStore } = require("./store");

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("MONGODB_URI não configurada no servidor.");
    process.exit(1);
  }
  const store = new MongoStore(uri, process.env.MONGODB_DB || "freeaviator");
  await store.init();
  const port = Number(process.env.PORT || 3000);
  const server = createApp({ store, env: process.env });
  server.listen(port, () => {
    console.log(`freeaviator-api ouvindo na porta ${port}`);
  });
}

main().catch((error) => {
  console.error("Falha ao iniciar a freeaviator-api:", error.message);
  process.exit(1);
});
