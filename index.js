const express = require("express");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

// Usa INTERNAL_DATABASE_URL que Render provee automáticamente
const pool = new Pool({
  connectionString: process.env.INTERNAL_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

// Endpoint para terminar conexiones
app.post("/admin/kill-connections", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT pg_terminate_backend(pid), pid, application_name, 
             extract(epoch from (now() - state_change)) as idle_seconds
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'idle'  
        AND state_change < now() - interval '10 minutes'
        AND pid <> pg_backend_pid()
    `);

    res.json({
      success: true,
      terminated: result.rows.length,
      connections: result.rows,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Endpoint para ver conexiones activas
app.get("/admin/connections", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT pid, usename, application_name, state, 
             client_addr, state_change
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
      ORDER BY state_change DESC
    `);

    res.json({
      total: result.rows.length,
      connections: result.rows,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log(`Admin service running on port ${PORT}`);
});
