require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const morgan = require('morgan');
const session = require('express-session');
const cors = require('cors');

const authRoutes = require('./routes/authRoutes');
const recuperacionRoutes = require('./routes/recuperacionContrasenaRoutes');
const alertasRoutes = require('./routes/alertasRoutes');
const camposRoutes = require('./routes/camposRoutes');
const criteriosRoutes = require('./routes/criteriosRoutes');
const mapRoutes = require('./routes/mapRoutes');
const medicionesRoutes = require('./routes/medicionesRoutes');
const sensoresRoutes = require('./routes/sensoresRoutes');
const unidadesRoutes = require('./routes/unidadesRoutes');
const usuariosRoutes = require('./routes/usuariosRoutes');

const UnidadesController = require('./controllers/unidadesController');
const SensoresController = require('./controllers/sensoresController');
const UnidadesModel = require('./models/unidadesModel');
const SensoresModel = require('./models/sensorModel');
const pool = require('./utils/dbConnection');
const wialon = require('./utils/wialonService');
const alertEngine = require('./utils/alertEngine');
const { verifyControlCenterRequest } = require('./controlCenterMetrics');
const { rateLimiter } = require('./utils/rateLimiter');

const app = express();

app.use(cors());
app.use(rateLimiter);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});

app.set('port', process.env.PORT || 3000);
app.use(morgan('dev'));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(session({
  secret: process.env.JWT_SECRET || 'secret',
  resave: true,
  saveUninitialized: true
}));

function verifyCC(req, res, actionId, body) {
  const secret = process.env.CC_AGROBOT_METRICS_SECRET || process.env.AMG_CONTROL_CENTER_METRICS_SECRET;
  if (!verifyControlCenterRequest(req.query, 'agrobot', secret, actionId, body)) { res.status(403).end(); return false; }
  return true;
}
async function counts() {
  const [users, devices, sensors, alerts] = await Promise.all([
    pool.promise().query('SELECT COUNT(*) AS total FROM usuarios'),
    pool.promise().query('SELECT COUNT(*) AS total FROM unidades'),
    pool.promise().query('SELECT COUNT(*) AS total FROM sensores'),
    pool.promise().query('SELECT COUNT(*) AS total FROM alertas'),
  ]);
  return { users: Number(users[0][0].total), devices: Number(devices[0][0].total), sensors: Number(sensors[0][0].total), alerts: Number(alerts[0][0].total) };
}
app.get('/api/control-center/v2/health', (req, res) => {
  if (!verifyCC(req, res)) return;
  res.json({ version: 2, product: 'agrobot', status: 'ok', generatedAt: new Date().toISOString() });
});
app.get('/api/control-center/v1/summary', async (req, res) => {
  if (!verifyCC(req, res)) return;
  try { const c = await counts(); res.json({ status: 'ok', slug: 'agrobot', generatedAt: new Date().toISOString(), summary: c }); } catch { res.status(503).json({ status: 'degraded' }); }
});
app.get('/api/control-center/v2/summary', async (req, res) => {
  if (!verifyCC(req, res)) return;
  try {
    const c = await counts();
    res.json({ version: 2, contractVersion: 2, product: 'agrobot', installationId: 'agrobot-default', environment: process.env.NODE_ENV === 'production' ? 'production' : 'development', generatedAt: new Date().toISOString(), status: 'ok', organizations: { provisioned: null, withData: null, active30d: null, linked: null, unlinked: null, applicability: 'not_applicable' }, metrics: [{ key: 'users.total', value: c.users, unit: 'count', period: 'all_time' }, { key: 'devices.total', value: c.devices, unit: 'count', period: 'all_time' }, { key: 'sensors.total', value: c.sensors, unit: 'count', period: 'all_time' }, { key: 'alerts.total', value: c.alerts, unit: 'count', period: 'all_time' }], capabilities: ['summary', 'sections'], sections: ['overview', 'telemetry'] });
  } catch { res.status(503).json({ status: 'degraded', version: 2, product: 'agrobot' }); }
});
app.get('/api/control-center/v2/organizations', async (req, res) => {
  if (!verifyCC(req, res)) return;
  res.json({ version: 2, product: 'agrobot', generatedAt: new Date().toISOString(), items: [], total: 0, limit: 50, offset: 0, nextCursor: null, note: 'AgroBot no modela organizaciones multi-tenant; no se reportan empresas ficticias.' });
});
app.get('/api/control-center/v2/usage', async (req, res) => {
  if (!verifyCC(req, res)) return;
  res.json({ version: 2, product: 'agrobot', generatedAt: new Date().toISOString(), window: 'last_90_days', series: [], coverage: 'not_applicable' });
});
app.get('/api/control-center/v2/sections/:sectionId', async (req, res) => {
  if (!verifyCC(req, res)) return;
  const sectionId = String(req.params.sectionId || '');
  if (!['overview', 'telemetry'].includes(sectionId)) return res.status(404).json({ status: 'error', message: 'Sección no registrada.' });
  try {
    const base = { version: 2, contractVersion: 2, product: 'agrobot', installationId: 'agrobot-default', environment: process.env.NODE_ENV === 'production' ? 'production' : 'development', generatedAt: new Date().toISOString(), sectionId };
    if (sectionId === 'overview') {
      const c = await counts();
      return res.json({ ...base, title: 'Resumen de telemetría', description: 'Conteos agregados; sin nombres de unidades ni mensajes de sensores.', coverage: 'partial', blocks: [
        { id: 'usuarios', kind: 'kpi', metricKey: 'users.total', value: c.users, unit: 'count', period: 'all_time', coverage: 'measured' },
        { id: 'unidades', kind: 'kpi', metricKey: 'devices.total', value: c.devices, unit: 'count', period: 'all_time', coverage: 'measured' },
        { id: 'sensores', kind: 'kpi', metricKey: 'sensors.total', value: c.sensors, unit: 'count', period: 'all_time', coverage: 'measured' },
        { id: 'alertas', kind: 'kpi', metricKey: 'alerts.total', value: c.alerts, unit: 'count', period: 'all_time', coverage: 'measured' },
        { id: 'cobertura', kind: 'health', status: c.sensors > 0 ? 'operational' : 'degraded', message: c.sensors > 0 ? 'Telemetría disponible' : 'Sin sensores registrados', coverage: 'measured' },
      ] });
    }
    const [rows] = await pool.promise().query('SELECT id_unidad, COUNT(*) AS sensores FROM sensores GROUP BY id_unidad ORDER BY id_unidad LIMIT 50');
    return res.json({ ...base, title: 'Telemetría por unidad', description: 'Conteo de sensores por unidad; sin lecturas individuales.', coverage: 'partial', blocks: [
      { id: 'unidades', kind: 'table', columns: [{ key: 'localOrgId', label: 'ID unidad' }, { key: 'sensors', label: 'Sensores', unit: 'count' }], rows: (rows || []).map((r) => ({ localOrgId: String(r.id_unidad), sensors: Number(r.sensores) || 0 })), coverage: 'partial' },
    ] });
  } catch { res.status(503).json({ status: 'degraded', version: 2, product: 'agrobot' }); }
});
app.post('/api/control-center/v2/actions/:actionId', async (req, res) => {
  const actionId = String(req.params.actionId || '');
  if (!/^[a-z][a-z0-9._-]{2,63}$/.test(actionId)) return res.status(400).json({ status: 'error', message: 'Acción inválida.' });
  const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
  if (!verifyCC(req, res, actionId, body)) return;
  if (body.actionId !== actionId) return res.status(400).json({ status: 'error', message: 'Acción no coincide.' });
  if (body.target !== 'agrobot') return res.status(400).json({ status: 'error', message: 'Target no coincide.' });
  if (actionId === 'collector.health.check') return res.json({ actionId, target: 'agrobot', status: 'ok', correlationId: String(body.correlationId || ''), idempotencyKey: String(body.idempotencyKey || ''), message: 'Producto saludable.', data: { state: 'up', product: 'agrobot' }, completedAt: new Date().toISOString() });
  return res.status(404).json({ status: 'error', actionId, target: 'agrobot', message: 'Acción no habilitada para este producto.', completedAt: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/auth', recuperacionRoutes);
app.use('/api/alertas', alertasRoutes);
app.use('/api/campos', camposRoutes);
app.use('/api/criterios', criteriosRoutes);
app.use('/api/mapa', mapRoutes);
app.use('/api/mediciones', medicionesRoutes);
app.use('/api/sensores', sensoresRoutes);
app.use('/api/unidades', unidadesRoutes);
app.use('/api/usuarios', usuariosRoutes);

app.use((err, req, res, next) => {
  console.error('[Error]', err.message);
  res.status(err.status || 500).json({
    message: err.message || 'Error interno del servidor',
  });
});

const unidadesModel = new UnidadesModel(pool);
const sensoresModel = new SensoresModel(pool);

async function seedearDesdeWialon() {
  try {
    const unidadesExistentes = await unidadesModel.obtenerUnidades();
    if (unidadesExistentes.length > 0) {
      console.log(`BD ya tiene ${unidadesExistentes.length} unidades. Omitiendo seed desde API.`);
      return;
    }

    console.log('Obteniendo unidades desde Wialon...');
    const session = await wialon.login();
    const units = await wialon.searchUnits(session.eid);

    for (const unit of units) {
      await unidadesModel.guardarUnidad({
        id_unidad: unit.id,
        nombre: unit.nm || unit.name,
        id_usuario: null,
      });

      console.log(`Cargando sensores para unidad ${unit.id}...`);
      const messages = await wialon.loadMessages(unit.id);
      for (const msg of messages) {
        await sensoresModel.guardarSensor({
          id_unidad: unit.id,
          temperatura_s1: msg.Parameters.Temperature_S1,
          temperatura_s2: msg.Parameters.Temperature_S2,
          humedad_s1: msg.Parameters.Humidity_S1,
          humedad_s2: msg.Parameters.Humidity_S2,
          electroconductividad_s1: msg.Parameters.Electroconductivity_S1,
          electroconductividad_s2: msg.Parameters.Electroconductivity_S2,
          gps_energia: msg.Parameters.GPS_Energy,
          energia_externa: msg.Parameters.External_Energy,
        });
      }
    }
    console.log('Seed desde Wialon completado.');
  } catch (error) {
    console.error('Error en seed desde Wialon:', error.message);
    console.log('El sistema arrancará igual. Usa npm run seed si tienes BD.');
  }
}

pool.ready.then(async () => {
  await seedearDesdeWialon();
  console.log('[AlertEngine] Manual — usa el boton "Generar Alertas" en el Dashboard (admin)');
});

app.listen(app.get('port'), () => {
  console.log(`Servidor escuchando en el puerto ${app.get('port')}`);
});

module.exports = app;
