require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { runExport } = require('./bot');

const app = express();

// Apenas a origem do Zendesk pode chamar o backend
app.use(cors({
  origin: /\.zendesk\.com$/,
}));
app.use(express.json());

// Middleware de autenticação por token fixo
app.use((req, res, next) => {
  if (req.path === '/health') return next();

  const authToken = process.env.AUTH_TOKEN;
  if (!authToken) {
    // Se AUTH_TOKEN não estiver configurado, bloqueia
    return res.status(500).json({ error: 'AUTH_TOKEN não configurado no servidor' });
  }

  const provided = req.headers['x-auth-token'];
  if (!provided || provided !== authToken) {
    return res.status(401).json({ error: 'Token de autenticação inválido ou ausente' });
  }

  next();
});

app.get('/health', (_, res) => res.json({ ok: true }));

app.post('/api/export', async (req, res) => {
  const { clinic_id } = req.body;

  if (!clinic_id) {
    return res.status(400).json({ error: 'clinic_id é obrigatório' });
  }

  if (!process.env.CAPIM_EMAIL || !process.env.CAPIM_PASSWORD) {
    return res.status(500).json({ error: 'Credenciais do bot não configuradas (CAPIM_EMAIL / CAPIM_PASSWORD)' });
  }

  try {
    const { zipBuffer, exportId } = await runExport(String(clinic_id).trim());

    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="clinica-${clinic_id}-export-${exportId}.zip"`,
      'Content-Length': zipBuffer.byteLength,
      'X-Export-Id': exportId,
    });
    res.send(zipBuffer);
  } catch (err) {
    console.error('[server] Erro no export:', err.message);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Bot backend rodando na porta ${PORT}`);
  console.log(`Conta: ${process.env.CAPIM_EMAIL || '(não configurado)'}`);
});
