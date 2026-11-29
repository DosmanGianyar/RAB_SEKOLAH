const { getPengaturanSekolahMap } = require('../db');
// ==========================================================================
// Komponen KOP Surat Resmi SMA Negeri 1 Gianyar (DOSMAN)
// Format Terbaru (Sesuai SIMS — Tanpa Tulisan Dinas Pendidikan, Font Vimala)
// Digunakan di seluruh format cetak resmi (A4 Portrait & A4 Landscape)
// ==========================================================================

/**
 * Menghasilkan markup HTML KOP Surat Resmi terbaru
 * @param {Object} options
 * @param {'portrait'|'landscape'} options.mode - Orientasi halaman cetak ('portrait' atau 'landscape')
 * @returns {string} HTML string
 */
function renderKopSurat({ mode = 'portrait' } = {}) {
  const modeClass = mode === 'landscape' ? 'landscape' : 'portrait';

  return `
    <div class="kop-resmi-wrapper ${modeClass}">
      <div class="kop-resmi-grid">
        <!-- Logo Pemprov Bali (Kiri) -->
        <div class="kop-resmi-logo">
          <img src="/img/logo-provinsi.png" alt="Logo Pemprov Bali" onerror="this.onerror=null; this.src='/img/logo-pemprov-bali.png';">
        </div>

        <!-- Teks Tengah (Aksara Bali Vimala + Latin Arial, Tanpa Dinas) -->
        <div class="kop-resmi-center">
          <div class="kop-resmi-aksara">ᬧᭂᬫᭂᬭᬶᬦ᭄ᬢᬄᬧ᭄ᬭᭀᬧᬶᬦ᭄ᬲᬶᬩᬮᬶ</div>
          <div class="kop-resmi-pemprov">PEMERINTAH PROVINSI BALI</div>

          <div class="kop-resmi-aksara">᭞ᬏᬲ᭄ ᬏᬫ᭄ ᬅ᭞ ᬦᭂᬕᭂᬭᬶ ᭞᭑᭞ ᬕ᭄ᬬᬜᬃ</div>
          <div class="kop-resmi-sekolah">SMA NEGERI 1 GIANYAR</div>

          <div class="kop-resmi-aksara-sm">ᬚᬮᬦ᭄&#x200C;ᬭᬢ᭄ᬦᬢᭂᬕᬮ᭄ᬢᬸᬕᬸᬕ᭄ᬬᬜᬃ᭞᭘᭐᭕᭑᭑᭞ᬢᬾᬮᬾᬧᭀᬦ᭄:(᭐᭓᭖᭑)᭙᭔᭓᭐᭓᭔</div>
          <div class="kop-resmi-alamat">Jalan Ratna, Tegal Tugu Gianyar (80511), Telepon : (0361) 943034</div>

          <div class="kop-resmi-kontak">Laman : www.sman1-gianyar.sch.id, Pos-el : sman1.gianyar1963@gmail.com</div>
          <div class="kop-resmi-npsn">NPSN. 50102079</div>
        </div>

        <!-- Logo DOSMAN (Kanan) -->
        <div class="kop-resmi-logo">
          <img src="/img/logo-dosman.png" alt="Logo SMAN 1 Gianyar (DOSMAN)" onerror="this.onerror=null; this.src='/img/logo-dosman-hd.png';">
        </div>
      </div>

      <div class="kop-resmi-border">
        <div class="line-single"></div>
      </div>
    </div>
  `;
}

/**
 * Menghasilkan blok CSS styling resmi KOP Surat
 * @param {'portrait'|'landscape'|'all'} mode
 * @returns {string} CSS string
 */
function getKopSuratCss(mode = 'all') {
  return `
    /* -------------------------------------------------------------
       FONT RESMI AKSARA BALI VIMALA (Sesuai KOP SIMS Terbaru)
    ------------------------------------------------------------- */
    @font-face {
      font-family: 'Vimala';
      src: url('/fonts/Vimala.ttf') format('truetype');
      font-weight: normal;
      font-style: normal;
    }

    .kop-resmi-wrapper {
      width: 100%;
      box-sizing: border-box;
      margin-bottom: 12px;
      font-family: 'Arial', 'Helvetica Neue', Helvetica, sans-serif;
      color: #000000;
    }

    .kop-resmi-wrapper.portrait {
      max-width: 740px;
      margin-left: auto;
      margin-right: auto;
    }

    .kop-resmi-grid {
      display: grid;
      grid-template-columns: 88px 1fr 88px;
      align-items: center;
      column-gap: 12px;
    }

    .kop-resmi-wrapper.landscape .kop-resmi-grid {
      grid-template-columns: 104px 1fr 104px;
      column-gap: 16px;
    }

    .kop-resmi-logo {
      display: flex;
      justify-content: center;
      align-items: center;
    }

    .kop-resmi-logo img {
      max-width: 100%;
      height: 88px;
      object-fit: contain;
    }

    .kop-resmi-wrapper.landscape .kop-resmi-logo img {
      height: 104px;
    }

    .kop-resmi-center {
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }

    .kop-resmi-aksara {
      font-family: 'Vimala', 'Arial', sans-serif;
      font-weight: 400;
      font-size: 15.5px;
      line-height: 1.3;
      margin-bottom: 3px;
      white-space: nowrap;
      -webkit-font-smoothing: antialiased;
    }

    .kop-resmi-aksara-sm {
      font-family: 'Vimala', 'Arial', sans-serif;
      font-weight: 400;
      font-size: 12px;
      line-height: 1.3;
      margin-top: 1px;
      margin-bottom: 3px;
      white-space: nowrap;
      -webkit-font-smoothing: antialiased;
    }

    .kop-resmi-pemprov {
      font-size: 14.5px;
      font-weight: 400;
      letter-spacing: 0.4px;
      margin-bottom: 3px;
      line-height: 1.1;
    }

    .kop-resmi-sekolah {
      font-size: 19.5px;
      font-weight: 700;
      letter-spacing: 0.6px;
      margin-bottom: 2px;
      line-height: 1.08;
    }

    .kop-resmi-alamat {
      font-size: 11px;
      font-weight: 400;
      margin-bottom: 0;
      line-height: 1.24;
      white-space: nowrap;
    }

    .kop-resmi-kontak {
      font-size: 10.5px;
      font-weight: 400;
      margin-bottom: 0;
      line-height: 1.24;
      white-space: nowrap;
    }

    .kop-resmi-npsn {
      font-size: 11px;
      font-weight: 400;
      letter-spacing: 0.3px;
      line-height: 1.24;
    }

    .kop-resmi-border {
      margin-top: 6px;
      width: 100%;
    }

    .kop-resmi-border .line-single {
      border-top: 3.5px solid #000000;
      margin: 0;
    }
  `;
}

module.exports = { renderKopSurat, getKopSuratCss };
