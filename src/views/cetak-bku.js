const { getPenandatanganMap, formatNipCetak, getPengaturanSekolahMap } = require('../db');
const { renderKopSurat, getKopSuratCss } = require('./kop-surat');

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatRupiah(val) {
  const num = Number(val) || 0;
  return 'Rp ' + num.toLocaleString('id-ID');
}

function renderCetakBku({ bku, bulan = '', tahun_ajaran = '' }) {
  const entries = (bku && Array.isArray(bku.entries)) ? bku.entries : [];
  const summary = (bku && bku.summary) ? bku.summary : {
    total_pagu: 0, saldo_awal: 0, total_penerimaan: 0, total_pengeluaran: 0, total_pajak: 0, saldo_akhir: 0
  };

  const SCH = typeof getPengaturanSekolahMap === 'function' ? getPengaturanSekolahMap() : {};
  const namaSekolah = SCH.nama_sekolah || 'SMA Negeri 1 Gianyar';
  const kotaSurat = SCH.kota_surat || 'Gianyar';
  const SG = getPenandatanganMap();
  const sg = (k) => SG[k] || { jabatan: '', nama: '-', nip: '' };

  const kepsekNama = sg('KEPSEK').nama;
  const kepsekNip = formatNipCetak(sg('KEPSEK').nip);
  const bendaharaNama = sg('BENDAHARA').nama;
  const bendaharaNip = formatNipCetak(sg('BENDAHARA').nip);

  const tglCetak = new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  const periodeLabel = bulan ? `Periode Bulan ${bulan}` : 'Semua Periode';
  const tahunLabel = tahun_ajaran && tahun_ajaran !== 'ALL' ? `Tahun Anggaran ${tahun_ajaran}` : 'Semua Tahun Anggaran';

  const rowsHtml = entries.length > 0
    ? entries.map((e) => `
        <tr>
          <td class="text-center">${e.no}</td>
          <td class="text-center" style="white-space:nowrap;">${escapeHtml(e.tanggal)}</td>
          <td style="font-size:8.5pt;">${escapeHtml(e.no_bukti)}</td>
          <td class="text-center" style="font-size:8.5pt;">${escapeHtml(e.kode_rekening)}</td>
          <td>${escapeHtml(e.uraian)}</td>
          <td class="text-right">${e.penerimaan > 0 ? formatRupiah(e.penerimaan) : '-'}</td>
          <td class="text-right">${e.pengeluaran > 0 ? formatRupiah(e.pengeluaran) : '-'}</td>
          <td class="text-right">${e.pajak > 0 ? formatRupiah(e.pajak) : '-'}</td>
          <td class="text-right"><strong>${formatRupiah(e.saldo)}</strong></td>
        </tr>
      `).join('')
    : `<tr><td colspan="9" class="text-center" style="padding:18px;">Belum ada mutasi kas pada periode ini.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Buku Kas Umum (BKU) - ${escapeHtml(namaSekolah)}</title>
  <style>
    @page { size: A4 portrait; margin: 12mm 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px 0 36px 0;
      background: #e2e8f0;
      font-family: "Times New Roman", Times, serif;
      color: #000000;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .print-toolbar {
      position: sticky; top: 0; z-index: 99;
      background: #0f172a; color: #fff; padding: 10px 20px;
      display: flex; justify-content: space-between; align-items: center;
      font-family: system-ui, sans-serif; margin-bottom: 16px;
    }
    .print-toolbar button {
      background: #10b981; color: #fff; border: none; padding: 8px 16px;
      border-radius: 6px; font-weight: 700; cursor: pointer;
    }
    .sheet {
      width: 210mm; min-height: 297mm; margin: 0 auto;
      padding: 12mm 15mm; background: #fff;
      box-shadow: 0 4px 16px rgba(15,23,42,0.14);
    }
    ${getKopSuratCss('portrait')}
    .bku-title {
      text-align: center; margin: 10px 0 12px 0;
    }
    .bku-title h2 {
      margin: 0; font-size: 13pt; font-weight: 800; text-decoration: underline;
    }
    .bku-title p {
      margin: 3px 0 0 0; font-size: 9.5pt;
    }
    .bku-summary {
      width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 9pt;
    }
    .bku-summary td {
      border: 1px solid #000; padding: 4px 8px;
    }
    .bku-table {
      width: 100%; border-collapse: collapse; font-size: 8.8pt;
    }
    .bku-table th, .bku-table td {
      border: 1px solid #000; padding: 4px 6px; vertical-align: top;
    }
    .bku-table th {
      background: #f1f5f9; text-align: center; font-weight: 700;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .sig-row-2col {
      display: grid; grid-template-columns: 1fr 1fr; column-gap: 24px;
      margin-top: 22px; font-size: 9.5pt; text-align: center;
    }
    .sig-space { height: 48px; }
    .sig-name { font-weight: 700; text-decoration: underline; }
    @media print {
      body { background: #fff !important; padding: 0 !important; }
      .print-toolbar { display: none !important; }
      .sheet { box-shadow: none !important; width: 100%; padding: 0; }
    }
  </style>
</head>
<body>
  <div class="print-toolbar">
    <div><strong>Pratinjau Buku Kas Umum (BKU)</strong> &mdash; ${escapeHtml(periodeLabel)} (${escapeHtml(tahunLabel)})</div>
    <button onclick="window.print()">Cetak / Simpan PDF (A4)</button>
  </div>
  <div class="sheet">
    ${renderKopSurat({ mode: 'portrait' })}
    <div class="bku-title">
      <h2>BUKU KAS UMUM (BKU)</h2>
      <p>${escapeHtml(periodeLabel)} &bull; ${escapeHtml(tahunLabel)}</p>
    </div>

    <table class="bku-summary">
      <tr>
        <td><strong>Saldo Awal Periode:</strong> ${formatRupiah(summary.saldo_awal)}</td>
        <td><strong>Pengembalian Kas:</strong> ${formatRupiah(summary.total_penerimaan)}</td>
        <td><strong>Total Pencairan/Keluar:</strong> ${formatRupiah(summary.total_pengeluaran)}</td>
        <td><strong>Total Pajak:</strong> ${formatRupiah(summary.total_pajak)}</td>
        <td><strong>Saldo Akhir:</strong> ${formatRupiah(summary.saldo_akhir)}</td>
      </tr>
    </table>

    <table class="bku-table">
      <thead>
        <tr>
          <th style="width:28px;">No</th>
          <th style="width:72px;">Tanggal</th>
          <th style="width:92px;">No. Bukti</th>
          <th style="width:70px;">Kode Rek.</th>
          <th>Uraian Transaksi</th>
          <th style="width:82px;">Masuk (Rp)</th>
          <th style="width:82px;">Keluar (Rp)</th>
          <th style="width:72px;">Pajak (Rp)</th>
          <th style="width:88px;">Saldo (Rp)</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="5" class="text-right"><strong>JUMLAH MUTASI PERIODE</strong></td>
          <td class="text-right"><strong>${formatRupiah(summary.total_penerimaan)}</strong></td>
          <td class="text-right"><strong>${formatRupiah(summary.total_pengeluaran)}</strong></td>
          <td class="text-right"><strong>${formatRupiah(summary.total_pajak)}</strong></td>
          <td class="text-right"><strong>${formatRupiah(summary.saldo_akhir)}</strong></td>
        </tr>
      </tfoot>
    </table>

    <div class="sig-row-2col">
      <div>
        Mengetahui,<br>Kepala ${escapeHtml(namaSekolah)}
        <div class="sig-space"></div>
        <div class="sig-name">${escapeHtml(kepsekNama)}</div>
        <div>${escapeHtml(kepsekNip)}</div>
      </div>
      <div>
        ${escapeHtml(kotaSurat)}, ${escapeHtml(tglCetak)}<br>Bendahara Sekolah
        <div class="sig-space"></div>
        <div class="sig-name">${escapeHtml(bendaharaNama)}</div>
        <div>${escapeHtml(bendaharaNip)}</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

module.exports = { renderCetakBku };
