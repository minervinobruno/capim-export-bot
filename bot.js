const axios = require('axios');
const { wrapper } = require('axios-cookiejar-support');
const { CookieJar } = require('tough-cookie');
const cheerio = require('cheerio');

const BASE_URL = 'https://api.dash.capim.com.br';
const POLL_INTERVAL_MS = 4000;
const POLL_MAX_ATTEMPTS = 75; // 5 minutos

function makeClient() {
  const jar = new CookieJar();
  return wrapper(axios.create({
    jar,
    withCredentials: true,
    maxRedirects: 10,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
  }));
}

async function getCsrfToken(client, url) {
  const res = await client.get(url);
  const $ = cheerio.load(res.data);
  const token = $('input[name="authenticity_token"]').val();
  if (!token) throw new Error(`CSRF token não encontrado em ${url}`);
  return token;
}

async function login(client) {
  const loginToken = await getCsrfToken(client, `${BASE_URL}/users/sign_in`);

  const res = await client.post(
    `${BASE_URL}/users/sign_in`,
    new URLSearchParams({
      authenticity_token: loginToken,
      'user[email]': process.env.CAPIM_EMAIL,
      'user[password]': process.env.CAPIM_PASSWORD,
      commit: 'Entrar',
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );

  // Verifica se ainda está na página de login (credenciais inválidas)
  const $ = cheerio.load(res.data);
  if ($('input[name="user[email]"]').length > 0) {
    throw new Error('Login falhou — verifique CAPIM_EMAIL e CAPIM_PASSWORD');
  }
}

async function createExport(client, clinicId) {
  const csrfToken = await getCsrfToken(client, `${BASE_URL}/backoffice/exports/new`);

  const res = await client.post(
    `${BASE_URL}/backoffice/exports`,
    new URLSearchParams({
      authenticity_token: csrfToken,
      'backoffice_exports_create_form[clinic_id]': String(clinicId),
      commit: 'Executar exportação',
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );

  // Após redirect, a URL final deve ser /backoffice/exports/{id}
  const finalUrl = res.request?.res?.responseUrl || res.config?.url || '';
  const match = finalUrl.match(/\/backoffice\/exports\/(\d+)/);
  if (!match) throw new Error(`Redirecionamento inesperado após criar export: ${finalUrl}`);

  return match[1]; // exportId
}

async function waitForCompletion(client, exportId) {
  for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));

    const res = await client.get(`${BASE_URL}/backoffice/exports/${exportId}`);
    const $ = cheerio.load(res.data);

    const statusEl = $('.badge, [class*="badge"]').first();
    const status = statusEl.text().trim().toLowerCase();

    if (status.includes('conclu')) {
      // Procura o link de download
      let downloadHref = null;
      $('a').each((_, el) => {
        const href = $(el).attr('href') || '';
        const text = $(el).text().trim().toLowerCase();
        if (text.includes('baixar') || href.includes('download')) {
          downloadHref = href;
        }
      });
      if (!downloadHref) throw new Error('Export concluído mas link de download não encontrado');
      return downloadHref;
    }

    if (status.includes('erro')) {
      const detail = $('[class*="error"], .alert').text().trim();
      throw new Error(`Exportação falhou: ${detail || 'erro desconhecido'}`);
    }

    console.log(`[poll ${i + 1}/${POLL_MAX_ATTEMPTS}] status: ${status || 'processando'} — html snippet: ${$('body').html()?.slice(0, 300)}`);
  }

  throw new Error('Timeout: exportação levou mais de 5 minutos');
}

async function downloadZip(client, href) {
  const url = href.startsWith('http') ? href : `${BASE_URL}${href}`;
  const res = await client.get(url, { responseType: 'arraybuffer' });
  return Buffer.from(res.data);
}

async function runExport(clinicId) {
  const client = makeClient();

  console.log(`[bot] Fazendo login...`);
  await login(client);

  console.log(`[bot] Criando exportação para clínica ${clinicId}...`);
  const exportId = await createExport(client, clinicId);

  console.log(`[bot] Export #${exportId} criado, aguardando conclusão...`);
  const downloadHref = await waitForCompletion(client, exportId);

  console.log(`[bot] Baixando ZIP: ${downloadHref}`);
  const zipBuffer = await downloadZip(client, downloadHref);

  console.log(`[bot] Concluído. ZIP: ${zipBuffer.byteLength} bytes`);
  return { zipBuffer, exportId };
}

module.exports = { runExport };
