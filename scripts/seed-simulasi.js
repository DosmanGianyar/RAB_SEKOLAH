const {
  db,
  initDatabase,
  syncAllPosPagu,
  createPengajuan,
  reviewProposalByBendahara,
  decisionProposalByKepsek,
  disburseProposal,
  submitLpjByGuru,
  verifyLpjByBendahara
} = require('../src/db');
const { hashPassword } = require('../src/security');

initDatabase();

function ensureUserAccount({ nama_lengkap, nip, email, password, role, unit_bagian, preserveExistingPassword = false }) {
  const existing = db.prepare('SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(nama_lengkap) = ?').get(email.toLowerCase(), nama_lengkap.toLowerCase());
  if (existing) {
    if (preserveExistingPassword) {
      db.prepare('UPDATE users SET must_change_password = 0, failed_login_count = 0, locked_until = NULL WHERE id = ?').run(existing.id);
    } else {
      db.prepare(`
        UPDATE users
        SET password = ?, must_change_password = 0, failed_login_count = 0, locked_until = NULL,
            password_changed_at = ?
        WHERE id = ?
      `).run(hashPassword(password), new Date().toISOString(), existing.id);
    }
    return db.prepare('SELECT id, nama_lengkap, email, nip, role, unit_bagian FROM users WHERE id = ?').get(existing.id);
  }

  const info = db.prepare(`
    INSERT INTO users (nama_lengkap, nip, email, password, role, unit_bagian, must_change_password)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `).run(nama_lengkap, nip || '-', email, hashPassword(password), role, unit_bagian);
  return db.prepare('SELECT id, nama_lengkap, email, nip, role, unit_bagian FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
}

function findPos(kodeRekening, keyword, minAmount) {
  let pos = db.prepare(`
    SELECT *, (pagu_awal - pagu_tercadangkan - total_terserap) AS sisa
    FROM pos_anggaran
    WHERE kode_rekening = ? AND (pagu_awal - pagu_tercadangkan - total_terserap) >= ?
    ORDER BY id ASC LIMIT 1
  `).get(kodeRekening, minAmount);

  if (!pos && keyword) {
    pos = db.prepare(`
      SELECT *, (pagu_awal - pagu_tercadangkan - total_terserap) AS sisa
      FROM pos_anggaran
      WHERE nama_pos LIKE ? AND (pagu_awal - pagu_tercadangkan - total_terserap) >= ?
      ORDER BY id ASC LIMIT 1
    `).get(`%${keyword}%`, minAmount);
  }

  if (!pos) {
    pos = db.prepare(`
      SELECT *, (pagu_awal - pagu_tercadangkan - total_terserap) AS sisa
      FROM pos_anggaran
      WHERE (pagu_awal - pagu_tercadangkan - total_terserap) >= ?
      ORDER BY sisa DESC LIMIT 1
    `).get(minAmount);
  }

  if (!pos) {
    throw new Error(`Tidak ditemukan pos anggaran dengan sisa minimal Rp ${minAmount.toLocaleString('id-ID')}`);
  }
  return pos;
}

function run() {
  console.log('=== Menyiapkan Akun Simulasi & 10 Usulan RAB Dummy si-DD ===');

  // 1. Pertahankan akun bawaan & sesuaikan sandi pimpinan/bendahara ke standar keamanan kuat
  const okta = ensureUserAccount({
    nama_lengkap: 'I Gusti Ngurah Nyoman Okta Ariawan, SSTP',
    nip: '198804252014022003',
    email: 'okta.sdm@sekolah.sch.id',
    password: 'OktaSdm#2026',
    role: 'ANALISIS_SDM',
    unit_bagian: 'Analisis SDM & Otorisasi Pimpinan'
  });

  const reina = ensureUserAccount({
    nama_lengkap: 'I Gusti Ayu Reina Cahyanti',
    nip: '198203152008012015',
    email: 'reina.bendahara@sekolah.sch.id',
    password: 'ReinaBend#2026',
    role: 'BENDAHARA',
    unit_bagian: 'Sub Bagian Keuangan & Tata Usaha'
  });

  const kepsek = ensureUserAccount({
    nama_lengkap: 'I Wayan Sudra Astra, S.Pd., M.Pd',
    nip: '196811201994121001',
    email: 'kepsek@sekolah.sch.id',
    password: 'KepsekSman1#2026',
    role: 'KEPALA_SEKOLAH',
    unit_bagian: 'Kepala SMA Negeri 1 Gianyar'
  });

  ensureUserAccount({
    nama_lengkap: 'daput',
    nip: '199501012022011002',
    email: 'daput',
    password: '007007',
    role: 'ADMIN',
    unit_bagian: 'Unit Pusat Data & TIK',
    preserveExistingPassword: true
  });

  const guru1 = ensureUserAccount({
    nama_lengkap: 'guru1',
    nip: '-',
    email: 'guru1',
    password: '123456',
    role: 'GURU',
    unit_bagian: 'Guru / Pembina Kegiatan',
    preserveExistingPassword: true
  });

  const guru2 = ensureUserAccount({
    nama_lengkap: 'guru2',
    nip: '-',
    email: 'guru2',
    password: '123456',
    role: 'GURU',
    unit_bagian: 'Guru / Pembina Kegiatan',
    preserveExistingPassword: true
  });

  const guru3 = ensureUserAccount({
    nama_lengkap: 'guru3',
    nip: '199103032022211003',
    email: 'guru3',
    password: 'Guru3#2026',
    role: 'GURU',
    unit_bagian: 'Guru / Pembina Karya Ilmiah & Akademik'
  });

  const guru4 = ensureUserAccount({
    nama_lengkap: 'guru4',
    nip: '199204042022212004',
    email: 'guru4',
    password: 'Guru4#2026',
    role: 'GURU',
    unit_bagian: 'Guru / Pembina Seni, Agama & Budaya Bali'
  });

  const guru5 = ensureUserAccount({
    nama_lengkap: 'guru5',
    nip: '199305052022211005',
    email: 'guru5',
    password: 'Guru5#2026',
    role: 'GURU',
    unit_bagian: 'Guru / Koordinator Sarana & Operasional'
  });

  const specs = [
    // --- GURU 1 ---
    {
      guru: guru1,
      kodeRek: '03.03.09.01',
      keyword: 'Lomba Bidang Akademik',
      nama_kegiatan: 'Pembinaan & Pengiriman Tim Olimpiade Sains Nasional (OSN) 2026',
      latar_belakang: 'Mempersiapkan siswa berprestasi SMA Negeri 1 Gianyar menghadapi seleksi OSN tingkat kabupaten dan provinsi pada bidang Matematika, Fisika, Kimia, Biologi, dan Informatika.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-12-03',
      tanggal_selesai: '2026-12-05',
      items: [
        { kategori: 'Jasa & Honorarium', deskripsi: 'Honorarium Pembimbing Eksternal Olimpiade (4 Sesi)', volume: 4, satuan: 'sesi', harga_satuan: 450000 },
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Penggandaan Modul Soal & Pembahasan OSN', volume: 50, satuan: 'paket', harga_satuan: 25000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Latihan Intensif Siswa & Pembina (5 Hari)', volume: 60, satuan: 'kotak', harga_satuan: 25000 }
      ],
      targetStage: 'MENUNGGU_REVIEW'
    },
    {
      guru: guru1,
      kodeRek: '03.03.08.13',
      keyword: 'MPLS',
      nama_kegiatan: 'Masa Pengenalan Lingkungan Sekolah (MPLS) Peserta Didik Baru',
      latar_belakang: 'Pengenalan budaya belajar, tata tertib, wawasan wiyata mandala, dan program ekstrakurikuler bagi siswa kelas X baru tahun ajaran 2026/2027.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-11-24',
      tanggal_selesai: '2026-11-26',
      items: [
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Atribut Name Tag, Tali & Map Peserta MPLS', volume: 120, satuan: 'paket', harga_satuan: 15000 },
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Spanduk Utama & Dekorasi Panggung Lapangan', volume: 2, satuan: 'buah', harga_satuan: 250000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Panitia OSIS & Pemateri (3 Hari)', volume: 120, satuan: 'porsi', harga_satuan: 25000 },
        { kategori: 'Jasa & Honorarium', deskripsi: 'Honorarium Pemateri Tamu Anti-Perundungan', volume: 2, satuan: 'orang', harga_satuan: 450000 }
      ],
      targetStage: 'DICAIRKAN',
      disburseInfo: {
        metode_pencairan: 'TRANSFER_BANK',
        bank_tujuan: 'Bank BPD Bali',
        nomor_rekening: '012.02.01.88421-9',
        nomor_referensi_transfer: 'TRF-BPD-20261123-01',
        tanggal_pencairan: '2026-11-23',
        catatan_pencairan: 'Dicairkan bertahap sesuai pengesahan Pimpinan. Harap segera lengkapi LPJ setelah kegiatan.',
        nomor_kode_kwitansi: 'KW-BOS-2026-011'
      }
    },

    // --- GURU 2 ---
    {
      guru: guru2,
      kodeRek: '03.03.09.02',
      keyword: 'Non Akademik',
      nama_kegiatan: 'Keikutsertaan Tim Basket & Atletik Porsenijar Kabupaten Gianyar',
      latar_belakang: 'Mendukung kontingen olahraga SMA Negeri 1 Gianyar mempertahankan juara umum pada ajang Pekan Olahraga dan Seni Pelajar Kabupaten Gianyar.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-12-08',
      tanggal_selesai: '2026-12-12',
      items: [
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Jersey Pertandingan Kontingen Basket & Atletik', volume: 24, satuan: 'stel', harga_satuan: 125000 },
        { kategori: 'Sewa Alat & Transportasi', deskripsi: 'Sewa Kendaraan Angkut Atlet & Ofisial (4 Hari)', volume: 4, satuan: 'unit/hari', harga_satuan: 350000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Air Mineral, Isotonik & Makan Atlet Bertanding', volume: 50, satuan: 'paket', harga_satuan: 20000 }
      ],
      targetStage: 'MENUNGGU_PERSETUJUAN_KEPSEK_0_OF_2'
    },
    {
      guru: guru2,
      kodeRek: '03.03.18.86.03',
      keyword: 'FLS3N',
      nama_kegiatan: 'Seleksi & Pentas Festival Lomba Seni Siswa Nasional (FLS3N)',
      latar_belakang: 'Fasilitasi seleksi internal dan pengiriman duta seni tari, vokal solo, desain poster, dan teater monolog ke tingkat provinsi.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-11-18',
      tanggal_selesai: '2026-11-20',
      items: [
        { kategori: 'Sewa Kostum & Properti', deskripsi: 'Sewa Kostum & Rias Penari Tari Kreasi Bali', volume: 5, satuan: 'paket', harga_satuan: 250000 },
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Kertas Gambar, Cat Akrilik & Kanvas Cabang Kriya', volume: 10, satuan: 'set', harga_satuan: 120000 },
        { kategori: 'Jasa & Honorarium', deskripsi: 'Honorarium Dewan Juri Seleksi Internal Sekolah', volume: 2, satuan: 'orang', harga_satuan: 400000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Peserta & Tim Pendamping FLS3N', volume: 30, satuan: 'kotak', harga_satuan: 20000 }
      ],
      targetStage: 'MENUNGGU_VERIFIKASI_LPJ',
      disburseInfo: {
        metode_pencairan: 'TUNAI',
        tanggal_pencairan: '2026-11-17',
        catatan_pencairan: 'Kas tunai diterima langsung oleh pembina seni.',
        nomor_kode_kwitansi: 'KW-BOS-2026-012'
      },
      lpjInfo: {
        tujuan_kegiatan: 'Menyeleksi dan memfasilitasi duta seni SMA Negeri 1 Gianyar mengikuti FLS3N 2026.',
        tempat_pelaksanaan: 'Aula SMAN 1 Gianyar & Taman Budaya',
        jumlah_peserta: '32 siswa dan 4 pembina seni',
        resume_hasil: 'Terpilih 6 perwakilan terbaik cabang tari kreasi, monolog, vokal solo, dan poster digital menuju tingkat provinsi.',
        kendala: 'Jadwal latihan bersamaan dengan ulangan harian sehingga latihan dilakukan sore hari.',
        solusi_tindak_lanjut: 'Disusun jadwal latihan terstruktur selepas jam pelajaran dengan pendampingan guru seni.',
        nota_items: [
          { nama_toko: 'Sanggar Sekar Wangi Gianyar', uraian: 'Sewa kostum dan tata rias 5 penari', nominal: 1250000 },
          { nama_toko: 'Toko Alat Lukis Bali Art', uraian: 'Kanvas, cat akrilik & perlengkapan lomba kriya', nominal: 1120000 },
          { nama_toko: 'Warung Sari Gianyar', uraian: 'Konsumsi peserta, panitia & juri seleksi', nominal: 580000 },
          { nama_toko: 'Kuitansi Honorarium Juri', uraian: 'Honorarium 2 dewan juri eksternal', nominal: 800000 }
        ],
        catatan_lpj: 'Seluruh bukti kuitansi asli terlampir dengan sisa kas Rp 100.000 siap disetor.'
      }
    },

    // --- GURU 3 ---
    {
      guru: guru3,
      kodeRek: '03.03.09.03',
      keyword: 'Karya Tulis Ilmiah',
      nama_kegiatan: 'Workshop & Pembimbingan Karya Ilmiah Remaja (KIR) Dosman',
      latar_belakang: 'Peningkatan kapasitas riset ilmiah remaja untuk penulisan esai, poster ilmiah, dan penelitian terapan siswa kelas X dan XI.',
      bidang_kegiatan: 'KURIKULUM',
      tanggal_mulai: '2026-12-06',
      tanggal_selesai: '2026-12-07',
      items: [
        { kategori: 'Jasa & Honorarium', deskripsi: 'Honorarium Narasumber Metodologi Riset Perguruan Tinggi', volume: 2, satuan: 'orang', harga_satuan: 600000 },
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Kit Alat Ukur & Bahan Uji Laboratorium Sederhana', volume: 10, satuan: 'paket', harga_satuan: 150000 },
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Cetak Poster Riset & Buku Panduan Penulisan KTI', volume: 40, satuan: 'eksemplar', harga_satuan: 15000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Snack & Makan Siang Peserta Workshop', volume: 40, satuan: 'paket', harga_satuan: 20000 }
      ],
      targetStage: 'DISETUJUI_SIAP_CAIR'
    },
    {
      guru: guru3,
      kodeRek: '03.03.08.03',
      keyword: 'MACDOS',
      nama_kegiatan: 'Pelaksanaan Babak Penyisihan & Final MACDOS 2026',
      latar_belakang: 'Penyelenggaraan kompetisi akademik tahunan Malini Academic Championship Dosman tingkat SMP se-Bali untuk mempromosikan prestasi sekolah.',
      bidang_kegiatan: 'KURIKULUM',
      tanggal_mulai: '2026-11-10',
      tanggal_selesai: '2026-11-11',
      items: [
        { kategori: 'Belanja Hadiah & Penghargaan', deskripsi: 'Trophy Juara 1, 2, 3 & Piagam Penghargaan 4 Bidang', volume: 12, satuan: 'paket', harga_satuan: 200000 },
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Percetakan Lembar Soal, LJK & Spanduk Event', volume: 1, satuan: 'paket', harga_satuan: 1600000 },
        { kategori: 'Sewa Alat & Tempat', deskripsi: 'Sewa Sound System & Tenda Registrasi Peserta', volume: 2, satuan: 'paket', harga_satuan: 750000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Panitia, Pengawas Ruangan & Tamu Undangan', volume: 80, satuan: 'paket', harga_satuan: 25000 }
      ],
      targetStage: 'SELESAI',
      disburseInfo: {
        metode_pencairan: 'TRANSFER_BANK',
        bank_tujuan: 'Bank BPD Bali',
        nomor_rekening: '012.02.05.55210-3',
        nomor_referensi_transfer: 'TRF-BPD-20261109-04',
        tanggal_pencairan: '2026-11-09',
        catatan_pencairan: 'Dana dicairkan penuh ke rekening panitia MACDOS.',
        nomor_kode_kwitansi: 'KW-BOS-2026-009'
      },
      lpjInfo: {
        tujuan_kegiatan: 'Menyelenggarakan babak penyisihan dan grand final MACDOS 2026 tingkat SMP se-Bali.',
        tempat_pelaksanaan: 'Kampus SMA Negeri 1 Gianyar',
        jumlah_peserta: '320 peserta SMP dan 45 panitia siswa/guru',
        resume_hasil: 'Seluruh rangkaian babak penyisihan dan final berjalan lancar tanpa kendala teknis.',
        kendala: 'Hujan ringan pada sore hari saat penutupan berlangsung.',
        solusi_tindak_lanjut: 'Seremoni penyerahan piala dipindahkan ke Aula Utama yang telah disiapkan.',
        nota_items: [
          { nama_toko: 'CV Piala Bali Jaya', uraian: 'Pengadaan 12 set piala akrilik & piagam', nominal: 2280000 },
          { nama_toko: 'Percetakan Rama Gianyar', uraian: 'Cetak naskah soal, LJK & backdrop MACDOS', nominal: 1520000 },
          { nama_toko: 'Putra Audio Rental', uraian: 'Sewa sound system & tenda registrasi', nominal: 1450000 },
          { nama_toko: 'Catering Ibu Made', uraian: 'Konsumsi pengawas ruangan dan panitia', nominal: 1900000 }
        ],
        catatan_lpj: 'Belanja riil Rp 7.150.000; sisa pengembalian kas Rp 350.000 telah disetorkan ke Bendahara.'
      }
    },

    // --- GURU 4 ---
    {
      guru: guru4,
      kodeRek: '03.03.25.04',
      keyword: 'Saraswati',
      nama_kegiatan: 'Persembahyangan & Sarana Upakara Hari Suci Saraswati',
      latar_belakang: 'Pelaksanaan upacara keagamaan Hari Raya Saraswati sebagai bentuk sujud syukur turunnya ilmu pengetahuan di lingkungan SMA Negeri 1 Gianyar.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-12-12',
      tanggal_selesai: '2026-12-12',
      items: [
        { kategori: 'Belanja Upakara & Adat', deskripsi: 'Banten Padmasana, Penjor, Pejati & Canang Sari Lengkap', volume: 1, satuan: 'paket', harga_satuan: 3800000 },
        { kategori: 'Jasa & Honorarium', deskripsi: 'Daksina Pemangku & Tabuh Pengiring Upacara', volume: 2, satuan: 'paket', harga_satuan: 750000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Guru, Pegawai & Panitia Rohani Hindu', volume: 60, satuan: 'paket', harga_satuan: 25000 }
      ],
      targetStage: 'MENUNGGU_PERSETUJUAN_KEPSEK_1_OF_2'
    },
    {
      guru: guru4,
      kodeRek: '03.03.09.04',
      keyword: 'Bahasa Bali',
      nama_kegiatan: 'Lomba Nyurat Aksara Bali & Dharma Wacana Tingkat Sekolah',
      latar_belakang: 'Pelestarian bahasa, aksara, dan sastra Bali di kalangan pelajar sejalan dengan program Bulan Bahasa Bali.',
      bidang_kegiatan: 'KESISWAAN',
      tanggal_mulai: '2026-12-15',
      tanggal_selesai: '2026-12-15',
      items: [
        { kategori: 'Belanja Bahan & Perlengkapan', deskripsi: 'Lontar, Pengrupak & Tinta Kemiri Peserta Nyurat Aksara', volume: 40, satuan: 'paket', harga_satuan: 35000 },
        { kategori: 'Jasa & Honorarium', deskripsi: 'Honorarium Dewan Juri Bahasa & Sastra Bali', volume: 3, satuan: 'orang', harga_satuan: 350000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Konsumsi Snack Peserta & Panitia Lomba', volume: 40, satuan: 'kotak', harga_satuan: 20000 }
      ],
      targetStage: 'PERLU_REVISI',
      revisiNote: 'Mohon sesuaikan rincian volume konsumsi peserta dengan jumlah pendaftar terkonfirmasi dan tambahkan rincian piagam pemenang.'
    },

    // --- GURU 5 ---
    {
      guru: guru5,
      kodeRek: '05.09.29.01',
      keyword: 'Cetak Spanduk',
      nama_kegiatan: 'Pengadaan Media Informasi, Spanduk & Modul Evaluasi Semester',
      latar_belakang: 'Pengadaan papan informasi kalender akademik dan pencetakan panduan teknis pelaksanaan penilaian akhir semester.',
      bidang_kegiatan: 'SARPRAS',
      tanggal_mulai: '2026-12-02',
      tanggal_selesai: '2026-12-03',
      items: [
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Spanduk Banner Informasi Tata Tertib Ujian (4x1 m)', volume: 2, satuan: 'buah', harga_satuan: 175000 },
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Penjilidan & Penggandaan Buku Panduan Pengawas', volume: 25, satuan: 'buku', harga_satuan: 20000 }
      ],
      targetStage: 'DISETUJUI_JALUR_CEPAT'
    },
    {
      guru: guru5,
      kodeRek: '06.05.32.01',
      keyword: 'Rapat Rutin',
      nama_kegiatan: 'Rapat Koordinasi Persiapan Ujian Akhir & Evaluasi Kinerja Semester',
      latar_belakang: 'Sinkronisasi jadwal pengawasan, kesiapan ruang kelas, serta evaluasi program kerja semester ganjil bersama seluruh pendidik dan tenaga kependidikan.',
      bidang_kegiatan: 'HUMAS',
      tanggal_mulai: '2026-12-04',
      tanggal_selesai: '2026-12-04',
      items: [
        { kategori: 'Belanja Konsumsi', deskripsi: 'Makan Siang Rapat Dewan Guru & Tenaga Kependidikan', volume: 80, satuan: 'kotak', harga_satuan: 30000 },
        { kategori: 'Belanja Konsumsi', deskripsi: 'Snack & Kopi Teh Rapat Pleno Sekolah', volume: 80, satuan: 'kotak', harga_satuan: 10000 },
        { kategori: 'Belanja Cetak & Penggandaan', deskripsi: 'Penggandaan Bahan Materi Rapat & Berita Acara', volume: 80, satuan: 'paket', harga_satuan: 5000 }
      ],
      targetStage: 'MENUNGGU_REVIEW'
    }
  ];

  const createdSummary = [];

  for (const spec of specs) {
    const existingProp = db.prepare(`
      SELECT id, nomor_surat_ajuan, status, total_dana_diajukan
      FROM pengajuan_kegiatan
      WHERE user_id = ? AND nama_kegiatan = ? AND COALESCE(is_deleted, 0) = 0
      LIMIT 1
    `).get(spec.guru.id, spec.nama_kegiatan);

    if (existingProp) {
      createdSummary.push({
        guru: spec.guru.email,
        nomor: existingProp.nomor_surat_ajuan,
        kegiatan: spec.nama_kegiatan,
        nominal: existingProp.total_dana_diajukan,
        status: existingProp.status,
        note: 'sudah ada'
      });
      continue;
    }

    const totalAjuan = spec.items.reduce((acc, it) => acc + (Number(it.volume) * Number(it.harga_satuan)), 0);
    const pos = findPos(spec.kodeRek, spec.keyword, totalAjuan);

    let prop = createPengajuan({
      user_id: spec.guru.id,
      pos_anggaran_id: pos.id,
      nama_kegiatan: spec.nama_kegiatan,
      latar_belakang: spec.latar_belakang,
      tanggal_mulai: spec.tanggal_mulai,
      tanggal_selesai: spec.tanggal_selesai,
      items: spec.items,
      bidang_kegiatan: spec.bidang_kegiatan
    });

    const stage = spec.targetStage;

    if (stage === 'PERLU_REVISI') {
      prop = reviewProposalByBendahara({
        proposal_id: prop.id,
        user_id: reina.id,
        catatan_bendahara: spec.revisiNote || 'Harap perbaiki rincian item belanja.',
        tindakan: 'REVISI'
      });
    } else if (stage !== 'MENUNGGU_REVIEW') {
      // Tahap Bendahara: Setujui rincian apa adanya
      const itemsKoreksi = prop.items.map(it => ({
        id: it.id,
        volume_disetujui: it.volume_ajuan,
        harga_satuan_disetujui: it.harga_satuan_ajuan,
        catatan_koreksi: '',
        status_item: 'DITERIMA'
      }));
      prop = reviewProposalByBendahara({
        proposal_id: prop.id,
        user_id: reina.id,
        items_koreksi: itemsKoreksi,
        catatan_bendahara: totalAjuan < 1000000
          ? 'Disetujui langsung oleh Bendahara (Jalur Cepat < Rp 1.000.000).'
          : 'Rincian lengkap dan sesuai pagu RKAS, diteruskan untuk otorisasi Pimpinan.',
        tindakan: 'SETUJUI'
      });

      if (stage === 'MENUNGGU_PERSETUJUAN_KEPSEK_1_OF_2') {
        prop = decisionProposalByKepsek({
          proposal_id: prop.id,
          user_id: okta.id,
          tindakan: 'APPROVE',
          catatan_kepsek: 'Disetujui Analisis SDM, menunggu otorisasi Kepala Sekolah.'
        });
      } else if (['DISETUJUI_SIAP_CAIR', 'DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ', 'SELESAI'].includes(stage)) {
        if (prop.status === 'MENUNGGU_PERSETUJUAN_KEPSEK') {
          prop = decisionProposalByKepsek({
            proposal_id: prop.id,
            user_id: okta.id,
            tindakan: 'APPROVE',
            catatan_kepsek: 'Disetujui Analisis SDM.'
          });
          prop = decisionProposalByKepsek({
            proposal_id: prop.id,
            user_id: kepsek.id,
            tindakan: 'APPROVE',
            catatan_kepsek: 'Disetujui Kepala Sekolah untuk dilaksanakan.'
          });
        }

        if (['DICAIRKAN', 'MENUNGGU_VERIFIKASI_LPJ', 'SELESAI'].includes(stage)) {
          const d = spec.disburseInfo || {};
          prop = disburseProposal({
            proposal_id: prop.id,
            user_id: reina.id,
            metode_pencairan: d.metode_pencairan || 'TUNAI',
            bank_tujuan: d.bank_tujuan || null,
            nomor_rekening: d.nomor_rekening || null,
            penerima_dana: spec.guru.nama_lengkap,
            nomor_referensi_transfer: d.nomor_referensi_transfer || null,
            tanggal_pencairan: d.tanggal_pencairan || '2026-11-25',
            catatan_pencairan: d.catatan_pencairan || 'Dana dicairkan oleh Bendahara.',
            nomor_kode_kwitansi: d.nomor_kode_kwitansi || null
          });

          if (['MENUNGGU_VERIFIKASI_LPJ', 'SELESAI'].includes(stage) && spec.lpjInfo) {
            prop = submitLpjByGuru({
              pengajuan_id: prop.id,
              user_id: spec.guru.id,
              total_belanja_riil: spec.lpjInfo.nota_items.reduce((s, n) => s + n.nominal, 0),
              catatan_lpj: spec.lpjInfo.catatan_lpj,
              nota_items: spec.lpjInfo.nota_items,
              tujuan_kegiatan: spec.lpjInfo.tujuan_kegiatan,
              tempat_pelaksanaan: spec.lpjInfo.tempat_pelaksanaan,
              jumlah_peserta: spec.lpjInfo.jumlah_peserta,
              resume_hasil: spec.lpjInfo.resume_hasil,
              kendala: spec.lpjInfo.kendala,
              solusi_tindak_lanjut: spec.lpjInfo.solusi_tindak_lanjut,
              tanggal_laporan: spec.tanggal_selesai,
              is_draft: false
            });

            if (stage === 'SELESAI') {
              prop = verifyLpjByBendahara({
                pengajuan_id: prop.id,
                user_id: reina.id,
                tindakan: 'TERIMA',
                catatan_verifikasi: 'Berkas LPJ, rincian nota, dan setoran sisa kas telah diterima lengkap.'
              });
            }
          }
        }
      }
    }

    createdSummary.push({
      guru: spec.guru.email,
      nomor: prop.nomor_surat_ajuan,
      kegiatan: prop.nama_kegiatan,
      nominal: prop.total_dana_disetujui || prop.total_dana_diajukan,
      status: prop.status,
      note: `pos ${pos.kode_rekening}`
    });
  }

  syncAllPosPagu();
  console.log('\n=== RINGKASAN PENGAJUAN SIMULASI ===');
  console.table(createdSummary);
  console.log('SEED_SIMULASI_SELESAI');
}

run();
