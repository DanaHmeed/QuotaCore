import { app } from "./app.js";
import { pool } from "./config/database.js";

const port = Number(process.env.PORT ?? 3000);

async function start() {
  await pool.query("SELECT 1");

  app.listen(port, () => {
    console.log(`QuotaCore listening on port ${port}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});