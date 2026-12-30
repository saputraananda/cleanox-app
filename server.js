import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'url';
import { Server as SocketServer } from 'socket.io';

import authRoutes from './api/auth/routes/auth.routes.js';
import cleanoxByWaschenProductionRoutes from './api/web/routes/cleanoxByWaschenProduction.routes.js';
import evidanceRoutes from './api/web/routes/evidance.routes.js';
import dashboardCleanoxRoutes from './api/web/routes/DashboardCleanox.routes.js';
import posTransactionsRoutes from './api/web/routes/posTransactions.routes.js';
import posCustomersRoutes from './api/web/routes/posCustomers.routes.js';
import posMasterRoutes from './api/web/routes/posMaster.routes.js';
import posDashboardRoutes from './api/web/routes/posDashboard.routes.js';
import posWaschenReferralRoutes from './api/web/routes/posWaschenReferral.routes.js';
import posAgendaRoutes from './api/web/routes/posAgenda.routes.js';
import posBundlesRoutes from './api/web/routes/posBundles.routes.js';
import wilayahRoutes from './api/web/routes/wilayah.routes.js';
import mobileAttendanceRoutes from './api/mobile/routes/mobileAttendance.routes.js';
import mobileTasksRoutes from './api/mobile/routes/mobileTasks.routes.js';
import mobileAgendaRoutes from './api/mobile/routes/mobileAgenda.routes.js';
import mobileKebersihanRoutes from './api/mobile/routes/mobileKebersihan.routes.js';
import mobileRiwayatRoutes from './api/mobile/routes/mobileRiwayat.routes.js';
import mobileLeaveRoutes from './api/mobile/routes/mobileLeave.routes.js';
import mobileOffDayRoutes from './api/mobile/routes/mobileOffDay.routes.js';
import mobileKasbonRoutes from './api/mobile/routes/mobileKasbon.routes.js';
import mobileOvertimeRoutes from './api/mobile/routes/mobileOvertime.routes.js';
import mobilePayslipRoutes from './api/mobile/routes/mobilePayslip.routes.js';
import academyRoutes from './api/mobile/academy/academy.routes.js';
import { CLEANOX_OJT_UPLOAD_DIR } from './api/mobile/academy/utils/academyUpload.js';
import internalPayslipRoutes from './api/internal/routes/internalPayslip.routes.js';
import internalPhotosRoutes from './api/internal/routes/internalPhotos.routes.js';
import externalPaymentProofsRoutes from './api/external/routes/externalPaymentProofs.routes.js';
import internalCustomerAccountsRoutes from './api/internal/routes/internalCustomerAccounts.routes.js';
import internalNotaDeletionsRoutes from './api/internal/routes/internalNotaDeletions.routes.js';
import { getAppBuildId } from './api/shared/utils/appBuildVersion.js';


dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = http.createServer(app);
const buildId = getAppBuildId();

const io = new SocketServer(httpServer, {
  path: '/socket.io',
  cors: {
    origin: process.env.CORS_ORIGIN || true,
    credentials: true,
  },
});

io.on('connection', (socket) => {
  socket.emit('app:version', { buildId });
});

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || 'http://localhost:5175',
    credentials: true,
  })
);
// sebelum express.json(): rute ini memeriksa hash isi mentah
app.use('/api/internal/customer-accounts', internalCustomerAccountsRoutes);
app.use('/api/internal/nota-deletions', internalNotaDeletionsRoutes);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

/* ── API Routes ───────────────────────────────────────── */
app.use('/api/auth', authRoutes);
app.use('/api/cleanox-by-waschen-production', cleanoxByWaschenProductionRoutes);
app.use('/api/evidance', evidanceRoutes);
app.use('/api/dashboard-cleanox', dashboardCleanoxRoutes);
app.use('/api/pos-transactions', posTransactionsRoutes);
app.use('/api/pos-customers', posCustomersRoutes);
app.use('/api/pos-master', posMasterRoutes);
app.use('/api/pos-dashboard', posDashboardRoutes);
app.use('/api/pos-waschen-referral', posWaschenReferralRoutes);
app.use('/api/pos-agenda', posAgendaRoutes);
app.use('/api/pos-bundles', posBundlesRoutes);
app.use('/api/wilayah', wilayahRoutes);
app.use('/api/mobile-attendance', mobileAttendanceRoutes);
app.use('/api/mobile-tasks', mobileTasksRoutes);
app.use('/api/mobile-agenda', mobileAgendaRoutes);
app.use('/api/mobile-kebersihan', mobileKebersihanRoutes);
app.use('/api/mobile-riwayat', mobileRiwayatRoutes);
app.use('/api/mobile-leave', mobileLeaveRoutes);
app.use('/api/mobile-off-day', mobileOffDayRoutes);
app.use('/api/mobile-kasbon', mobileKasbonRoutes);
app.use('/api/mobile-overtime', mobileOvertimeRoutes);
app.use('/api/mobile-payslip', mobilePayslipRoutes);
app.use('/api/academy', academyRoutes);
app.use('/cleanox-uploads/academy/ojt', express.static(CLEANOX_OJT_UPLOAD_DIR));
app.use('/api/internal/payslips', internalPayslipRoutes);
app.use('/api/internal/photos', internalPhotosRoutes);
app.use('/api/external/payment-proofs', externalPaymentProofsRoutes);

/* ── Avatar Image Proxy (Bypasses CORS for PDF & Client Images) ── */
app.get('/api/avatar-proxy', (req, res) => {
  const rawPath = req.query.path || req.query.url;
  if (!rawPath) return res.status(400).send('Missing path parameter');
  let targetUrl = String(rawPath).trim();
  if (!/^https?:\/\//i.test(targetUrl)) {
    const clean = targetUrl.startsWith('/') ? targetUrl : `/${targetUrl}`;
    targetUrl = `https://api.waschenalora.com${clean}`;
  }
  const client = targetUrl.startsWith('https') ? https : http;
  client.get(targetUrl, (upstream) => {
    if (upstream.statusCode !== 200) {
      return res.status(upstream.statusCode).send('Upstream image error');
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', upstream.headers['content-type'] || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    upstream.pipe(res);
  }).on('error', (err) => {
    res.status(502).send('Error proxying avatar');
  });
});

/* ── Serve built React app in production ─────────────── */
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, 'dist')));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'dist', 'index.html'));
  });
}

const PORT = process.env.PORT || 6000;
httpServer.listen(PORT, () => {
  console.log(`🚀  Server running on http://localhost:${PORT}`);
  console.log(`🌍  Mode: ${process.env.NODE_ENV || 'development (NODE_ENV not set)'}`);
  console.log(`📦  Build ID: ${buildId}`);
});
