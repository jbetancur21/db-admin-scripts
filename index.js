const express = require('express');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

// Validar que existe la URL de conexión
if (!process.env.INTERNAL_DATABASE_URL) {
  console.error('ERROR: INTERNAL_DATABASE_URL no está configurada');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.INTERNAL_DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Ver conexiones activas con análisis
app.get('/admin/connections', async (req, res) => {
  try {
    // Análisis por estado
    const summary = await pool.query(`
      SELECT 
        state,
        count(*) as total,
        round(avg(extract(epoch from (now() - state_change)))) as avg_idle_seconds
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
      GROUP BY state
      ORDER BY total DESC
    `);
    
    // Detalle de conexiones
    const details = await pool.query(`
      SELECT 
        pid, 
        usename, 
        application_name, 
        state,
        client_addr,
        to_char(state_change, 'YYYY-MM-DD HH24:MI:SS') as last_change,
        round(extract(epoch from (now() - state_change))) as idle_seconds
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
      ORDER BY state_change DESC
      LIMIT 50
    `);
    
    res.json({
      timestamp: new Date().toISOString(),
      summary: summary.rows,
      total_connections: details.rows.length,
      connections: details.rows
    });
  } catch (error) {
    console.error('Error getting connections:', error);
    res.status(500).json({ error: error.message });
  }
});

// Limpieza segura de conexiones
app.post('/admin/safe-cleanup', async (req, res) => {
  try {
    // Primero verificar el estado actual
    const preview = await pool.query(`
      SELECT 
        state, 
        count(*) as total
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
      GROUP BY state
    `);
    
    const activeConnections = preview.rows.find(r => r.state === 'active');
    const activeCount = activeConnections ? activeConnections.total : 0;
    
    // No limpiar si hay muchas conexiones activas
    if (activeCount > 10) {
      return res.status(400).json({
        error: 'No es seguro limpiar ahora: demasiadas conexiones activas',
        active_connections: activeCount,
        preview: preview.rows,
        recommendation: 'Intenta más tarde cuando haya menos actividad'
      });
    }
    
    // Terminar solo conexiones IDLE viejas (más de 15 minutos)
    const result = await pool.query(`
      SELECT 
        pg_terminate_backend(pid) as terminated,
        pid,
        application_name,
        round(extract(epoch from (now() - state_change))) as idle_seconds
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND state = 'idle'
        AND state_change < now() - interval '15 minutes'
        AND pid <> pg_backend_pid()
    `);
    
    // Verificar estado después de limpiar
    const after = await pool.query(`
      SELECT count(*) as remaining
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
    `);
    
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      terminated: result.rows.length,
      terminated_connections: result.rows,
      remaining_connections: after.rows[0].remaining,
      preview_before: preview.rows
    });
    
  } catch (error) {
    console.error('Error during cleanup:', error);
    res.status(500).json({ error: error.message });
  }
});

// Cleanup agresivo (solo usar en emergencias)
app.post('/admin/force-cleanup', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        pg_terminate_backend(pid) as terminated,
        pid,
        usename,
        application_name,
        state
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND application_name NOT LIKE '%render%'
    `);
    
    res.json({
      warning: 'FORZADO: Se terminaron todas las conexiones',
      timestamp: new Date().toISOString(),
      terminated: result.rows.length,
      connections: result.rows
    });
    
  } catch (error) {
    console.error('Error during force cleanup:', error);
    res.status(500).json({ error: error.message });
  }
});

// Manejo de errores global
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// Iniciar servidor
app.listen(PORT, () => {
  console.log(`✅ DB Admin Service running on port ${PORT}`);
  console.log(`📊 Endpoints disponibles:`);
  console.log(`   GET  /health`);
  console.log(`   GET  /admin/connections`);
  console.log(`   POST /admin/safe-cleanup`);
  console.log(`   POST /admin/force-cleanup (⚠️ usar con cuidado)`);
});

// Manejo de cierre graceful
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, closing connections...');
  await pool.end();
  process.exit(0);
});
