// JetTakip Kurye — çekirdek (arayüzden bağımsız; tarayıcıda window.JTC, Node testlerinde require ile).
// - api: ortak defterin public.defter_* fonksiyonları (Supabase REST /rest/v1/rpc/...). Kimlik = cihazın gizli anahtarı.
// - kuyruk: internet yokken basılan "dükkândan aldım / fiş fotoğrafı / teslim ettim / bırakıyorum" sırayla saklanır,
//   internet gelince aynı eylem kimliğiyle gönderilir (merkezde tekrar zararsız). "ALIYORUM" kuyruğa ALINMAZ
//   (alma o anki duruma göre bir yarış; 10 dk önce basılmış bir alma sonradan gelip siparişi kapmamalı).
// - mantik: düğme kuralları, para / ödeme yazıları, uyarılar.
// Müşteri bilgisi (ad, telefon, adres) telefonda kalıcı saklanmaz: sadece ekrandaki listede (bellekte) durur.
(function (kok, fabrika) {
  const m = fabrika();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else kok.JTC = m;
})(typeof self !== 'undefined' ? self : this, function () {
  class CevrimdisiHata extends Error {
    constructor(neden) {
      super('İnternet yok');
      this.cevrimdisi = true;
      this.neden = neden;
    }
  }
  class SunucuHata extends Error {
    constructor(mesaj, durum) {
      super(mesaj);
      this.durum = durum;
    }
  }

  function api({ merkez, anahtar, fetchFn, zamanAsimiMs = 15000 }) {
    const f = fetchFn || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    async function rpc(fn, args) {
      if (!merkez) throw new SunucuHata('Merkez adresi ayarlanmamış', 0);
      let r;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const t = ctl ? setTimeout(() => ctl.abort(), zamanAsimiMs) : null;
      try {
        r = await f(`${merkez.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', apikey: anahtar || '', authorization: `Bearer ${anahtar || ''}` },
          body: JSON.stringify(args || {}),
          signal: ctl ? ctl.signal : undefined,
        });
      } catch (e) {
        throw new CevrimdisiHata(e && e.message);
      } finally {
        if (t) clearTimeout(t);
      }
      if (r.status >= 500 || r.status === 0) throw new CevrimdisiHata('sunucu ' + r.status);
      let govde = null;
      try {
        govde = await r.json();
      } catch (e) {
        govde = null;
      }
      if (!r.ok) throw new SunucuHata((govde && (govde.message || govde.error)) || `HTTP ${r.status}`, r.status);
      return govde;
    }
    return { rpc };
  }

  /**
   * "Bu telefondan çıkış yap" merkezde o cihazı kapatır (25.12): defter_cihaz_cikis. İnternet yoksa kayda alınır, sonra
   * (internet gelince / açılışta) denenir. depo: { oku() → metin | null, yaz(metin | null) }. Kayıt: [{ m: merkez, a: cihaz
   * anahtarı, z: zaman }] (kişisel bilgi yok). Yalnız bu merkezin kayıtları gönderilir; başka merkezinki dokunulmadan kalır.
   * Başarı, merkezin reddi ya da fonksiyonun merkezde olmaması (eski merkez: bugünkü davranış) → kayıt bırakılır; yalnız
   * internet yoksa kalır. En çok 5 kayıt, 7 günden eskisi gönderilmeden atılır. İnternet varken telefona hiçbir şey yazılmaz.
   */
  const CIKIS_SAKLA_MS = 7 * 864e5;
  function cikisBekleyen({ depo, merkez, rpc, simdi = () => Date.now() }) {
    const gecerli = (a) => typeof a === 'string' && a.length >= 32;
    const oku = () => {
      try { const l = JSON.parse(depo.oku() || '[]'); return Array.isArray(l) ? l.filter((x) => x && gecerli(x.a)) : []; } catch (e) { return []; }
    };
    const taze = (x) => simdi() - Number(x.z || 0) < CIKIS_SAKLA_MS;
    const yaz = (l) => depo.yaz(l.length ? JSON.stringify(l) : null);
    async function dene(a) {
      try { await rpc('defter_cihaz_cikis', { p_anahtar: a }); return 'tamam'; } catch (e) { return e && e.cevrimdisi ? 'cevrimdisi' : 'red'; }
    }
    let suren = null;
    async function gonderBir() {
      const ilk = oku();
      if (!ilk.length) return 0;
      let kalan = ilk.filter(taze), gitti = 0;
      for (const x of kalan.filter((y) => y.m === merkez)) {
        const s = await dene(x.a);
        if (s === 'cevrimdisi') break; // internet yok: sıra korunur, sonra
        if (s === 'tamam') gitti++;
        kalan = kalan.filter((y) => !(y.m === merkez && y.a === x.a));
      }
      // Bu arada yeni kayıt eklendiyse o da korunur
      const simdiki = oku().filter((y) => !ilk.some((z) => z.m === y.m && z.a === y.a));
      const son = [...kalan, ...simdiki];
      if (son.length !== ilk.length || son.some((y, i) => y.a !== ilk[i].a || y.m !== ilk[i].m)) yaz(son);
      return gitti;
    }
    return {
      /** Çıkışta: merkeze hemen söylenir; internet yoksa kayda alınır. 'tamam' | 'cevrimdisi' | 'red' */
      async cikis(a) {
        if (!gecerli(a)) return 'red';
        const s = await dene(a);
        if (s === 'cevrimdisi') yaz([...oku().filter((x) => taze(x) && !(x.m === merkez && x.a === a)), { m: merkez, a, z: simdi() }].slice(-5));
        return s;
      },
      /** Bekleyenleri gönderir (aynı anda bir kez); gönderilen sayısı */
      gonder() {
        if (!suren) suren = gonderBir().finally(() => { suren = null; });
        return suren;
      },
      bekleyen: () => oku().filter((x) => taze(x) && x.m === merkez).length,
    };
  }

  /** Rastgele tekil kimlik (eylem kimliği, cihaz anahtarı) */
  function rastgele(bayt = 16) {
    const a = new Uint8Array(bayt);
    const c = typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto : require('crypto').webcrypto;
    c.getRandomValues(a);
    return Array.from(a, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  const eylemKimligi = () => 'e-' + rastgele(12);

  /**
   * Tarayıcı kaydının adı (11.11): TEST derlemesinde jt_x → jt_test_x, canlıda jt_x aynen. TEST (/kurye-test/) ve canlı (/kurye/)
   * aynı alan adında; ayrı adlarla birbirinin kaydını görmezler.
   */
  function kayitAdi(k, ortam) {
    k = String(k);
    return ortam === 'TEST' && k.startsWith('jt_') && !k.startsWith('jt_test_') ? 'jt_test_' + k.slice(3) : k;
  }

  /**
   * İnternetsiz kuyruk. depo: { oku(): dizi, yaz(dizi) } (tarayıcıda localStorage). Kuyruktaki işlem:
   * { eylem, fn, args, siparis, tur, eklendi }. isle(): sırayla gönderir; internet yoksa durur (sıra korunur),
   * sunucu cevap verdiyse (sonuç ne olursa olsun) işlem kuyruktan çıkar ve sonucu bildirilir.
   * Geçici cevap (29.12): 401 / 408 / 429'da iş sırasında kalır, artan aralıkla (5 sn → 5 dk) yeniden denenir; en az 12 deneme VE 1
   * saat olduysa bırakılır (arkadakiler sonsuza kadar beklemesin). 404 en çok 3 deneme. Bırakılan: { sonuc: 'hata', vazgecildi: true }.
   * isle({ hemen: true }): bekleme süresine bakmadan dener (çıkışta).
   * ekle({ ..., sonra }): o ana kadar gönderilmez (teslimde konum beklenir); guncelle(eylem, args): eksik bilgiyi ekler, beklemeyi kaldırır.
   */
  const GECICI = new Set([401, 408, 429]);
  const kuyrukBekleme = (n) => Math.min(5000 * 2 ** (n - 1), 300000);
  function kuyruk({ depo, rpc, bildir = () => {}, simdi = () => Date.now() }) {
    let calisiyor = false, bitis = Promise.resolve();
    const oku = () => {
      try {
        const x = depo.oku();
        return Array.isArray(x) ? x : [];
      } catch (e) {
        return [];
      }
    };
    function ekle(islem) {
      const l = oku();
      if (l.some((x) => x.eylem === islem.eylem)) return; // aynı basış iki kez eklenmez
      l.push({ ...islem, eklendi: simdi() });
      depo.yaz(l);
    }
    // İş bu arada gittiyse hiçbir şey yapmaz (yeniden kuyruğa girmez)
    function guncelle(eylem, args) {
      depo.yaz(oku().map((x) => (x.eylem === eylem ? { ...x, args: { ...x.args, ...args }, sonra: x.deneme ? x.sonra : 0 } : x)));
    }
    async function isle({ hemen = false } = {}) {
      if (calisiyor) return { gonderilen: 0, bekleyen: oku().length };
      calisiyor = true;
      let bitti;
      bitis = new Promise((z) => { bitti = z; });
      let gonderilen = 0;
      try {
        for (;;) {
          const l = oku();
          if (!l.length) break;
          const x = l[0], kalan = Number(x.sonra || 0) - simdi();
          if (!hemen && kalan > 0 && kalan <= 300000) break; // daha uzunsa telefonun saati değişmiş: beklenmez
          let sonuc;
          try {
            sonuc = await rpc(x.fn, { ...x.args, p_eylem: x.eylem });
          } catch (e) {
            if (e && e.cevrimdisi) break; // sıra korunur, sonra tekrar
            sonuc = { sonuc: 'hata', mesaj: (e && e.message) || String(e) };
            const durum = e && e.durum;
            if (GECICI.has(durum) || durum === 404) {
              const deneme = (x.deneme || 0) + 1, ilk = x.ilk || simdi();
              if (durum === 404 ? deneme < 3 : deneme < 12 || simdi() - ilk < 3600000) {
                depo.yaz(oku().map((y) => (y.eylem === x.eylem ? { ...y, deneme, ilk, sonra: simdi() + kuyrukBekleme(deneme) } : y)));
                break; // sıra korunur
              }
              sonuc.vazgecildi = true;
            }
          }
          depo.yaz(oku().filter((y) => y.eylem !== x.eylem));
          gonderilen += 1;
          bildir(x, sonuc);
        }
      } finally {
        calisiyor = false;
        bitti();
      }
      return { gonderilen, bekleyen: oku().length };
    }
    // bitince: o an süren gönderim bitince (çıkışta beklenir)
    return { ekle, guncelle, isle, bitince: () => bitis, bekleyen: () => oku(), siparisIcin: (id) => oku().filter((x) => x.siparis === id) };
  }

  // Kuyruktaki işin kuryeye gösterilen adı (çıkışta kalan / kaybolan işler; 29.12)
  const ISLEM_ADI = { restoranda: 'Restorandayım', dukkandan_aldi: 'Paketi aldım', teslim: 'Teslim ettim', teslim_edilemedi: 'Teslim edemedim', birak: 'Paketi bıraktım', foto: 'Fiş fotoğrafı',
    pos_aldi: 'POS\'u aldım', pos_iade: 'POS\'u iade ettim', nakit_yanit: 'Nakit cevabı', nakit_verdim: 'Parayı verdim' };
  const islemAdi = (x) => ISLEM_ADI[x && x.tur] || 'İşlem';

  // ------------------------------------------------------------------ mantık
  const ODEME = { nakit: 'Nakit', kapida_kart: 'Kapıda kart', yemek_karti: 'Yemek kartı', online: 'Online ödendi', bilinmiyor: 'Ödeme bilinmiyor' };
  const odemeAdi = (o) => ODEME[o] || String(o || '');
  const para = (x) => (x == null || x === '' ? '-' : Number(x).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' TL');

  // Durumlar (merkezdeki iç adlar → kuryenin gördüğü ad). Karar 02.11: iç adlar aynı, restoranda ve teslim_edilemedi eklendi.
  const DURUM_ADI = {
    yeni: 'Havuzda', alindi: 'Restorana gidiyor', restoranda: 'Restoranda', yolda: 'Paket alındı — yolda',
    teslim: 'Teslim edildi', teslim_edilemedi: 'Teslim edilemedi', iptal: 'İptal',
  };
  const durumAdi = (d) => DURUM_ADI[d] || String(d || '');
  // Kuryenin adımları: işlem → hedef durum (merkezdeki defter_durum ve geçiş tablosuyla aynı)
  const ADIM = { restoranda: 'restoranda', dukkandan_aldi: 'yolda', teslim: 'teslim', teslim_edilemedi: 'teslim_edilemedi', birak: 'yeni' };
  const BITIS = new Set(['teslim', 'teslim_edilemedi', 'yeni', 'iptal']);

  /** Kuyrukta bekleyen adımlar uygulanınca siparişin durumu (internet yokken sıradaki adıma geçilebilsin) */
  function tahminiDurum(s, bekleyen = []) {
    let d = s.durum;
    for (const x of bekleyen) if (ADIM[x.tur]) d = ADIM[x.tur];
    return d;
  }

  /**
   * Bir siparişte hangi düğmeler var? Tek adım düğmesi: RESTORANDAYIM → PAKETİ ALDIM → TESLİM ETTİM; ayrıca
   * "Teslim edemedim" (paket alındıktan sonra) ve "Bırakıyorum" (paketi almadan önce).
   * s: sunucudaki sipariş; bekleyen: bu siparişin kuyruktaki işlemleri; fotoHazir: telefonda çekilmiş foto var mı.
   * Dönüş: [{ ad, etiket, acik, neden, ikincil }]
   */
  function dugmeler(s, { bekleyen = [], fotoHazir = false } = {}) {
    const kuyrukta = (tur) => bekleyen.some((x) => x.tur === tur);
    const fotoTamam = s.fis_alindi || kuyrukta('foto') || fotoHazir;
    const d = tahminiDurum(s, bekleyen);
    if (BITIS.has(d) && d !== s.durum) return [{ ad: 'bekliyor', etiket: 'Gönderilmeyi bekliyor…', acik: false }];
    const birak = { ad: 'birak', etiket: 'Bırakıyorum', acik: true, ikincil: true };
    if (d === 'alindi') return [{ ad: 'restoranda', etiket: 'RESTORANDAYIM', acik: true }, birak];
    if (d === 'restoranda') return [{ ad: 'dukkandan_aldi', etiket: 'PAKETİ ALDIM', acik: true }, birak];
    if (d === 'yolda') {
      const l = [];
      if (s.fis_zorunlu) l.push({ ad: 'foto', etiket: fotoTamam ? 'FİŞ FOTOĞRAFI ✓ (yeniden çek)' : 'FİŞ FOTOĞRAFI ÇEK', acik: true, ikincil: Boolean(fotoTamam) });
      l.push({
        ad: 'teslim',
        etiket: 'TESLİM ETTİM',
        acik: !s.fis_zorunlu || Boolean(fotoTamam),
        neden: s.fis_zorunlu && !fotoTamam ? 'Kapıda kart: önce fiş fotoğrafı' : null,
      });
      l.push({ ad: 'teslim_edilemedi', etiket: 'Teslim edemedim', acik: true, ikincil: true });
      return l;
    }
    return [];
  }

  /**
   * "Teslim edemedim" seçimi: nedenler merkezden gelir (defter_kurye_ozet.nedenler; liste tek yerde: SQL tablosu).
   * Dönüş: { ok, hata } — neden listede olmalı; açıklama zorunlu nedende ("Diğer") açıklama boş olamaz.
   */
  function nedenDogrula(nedenler, kod, aciklama) {
    const n = (nedenler || []).find((x) => x.kod === kod);
    if (!n) return { ok: false, hata: 'Bir neden seçin.' };
    if (n.aciklama_zorunlu && !String(aciklama || '').trim()) return { ok: false, hata: `"${n.ad}" için kısa bir açıklama yazın.` };
    return { ok: true, hata: null };
  }

  /** Gösterilecek iptal uyarısı: kuryenin henüz "Gördüm" demediği ilk iptal (ozet.iptaller), bu oturumda kapatılanlar hariç */
  function iptalUyarisi(ozet, kapatilan = new Set()) {
    return ((ozet && ozet.iptaller) || []).find((x) => !kapatilan.has(x.id)) || null;
  }

  // Tam ekran uyarılar (GÖRDÜM'e kadar kalır): iptal + yönetici işlemleri (02.11: havuza geri alındı, başka kuryeye devredildi,
  // sana devredildi). Kaynak: defter_kurye_ozet.iptaller ve .uyarilar.
  const UYARI_METNI = {
    iptal: () => ({ baslik: 'İPTAL', alt: 'Bu siparişe gitmeyin', renk: 'kirmizi' }),
    geri_alindi: (no) => ({ baslik: 'GERİ ALINDI', alt: `Paket #${no} havuza geri alındı — bu siparişe gitme`, renk: 'kirmizi' }),
    devredildi: (no) => ({ baslik: 'DEVREDİLDİ', alt: `Paket #${no} başka kuryeye devredildi — artık sende değil`, renk: 'kirmizi' }),
    devralindi: (no) => ({ baslik: 'SANA DEVREDİLDİ', alt: `Paket #${no} sana devredildi`, renk: 'mavi' }),
    atandi: (no) => ({ baslik: 'SANA ATANDI', alt: `Paket #${no} sana atandı — Paketlerim'de`, renk: 'mavi' }), // 03.11: panelden elle atama
  };
  function ekranUyarilari(ozet) {
    const l = [];
    for (const x of (ozet && ozet.iptaller) || []) l.push({ anahtar: 'iptal:' + x.id, tur: 'iptal', siparis_id: x.id, dukkan: x.dukkan, mahalle: x.mahalle, kaynak_no: x.kaynak_no, kisa_no: x.kisa_no });
    for (const x of (ozet && ozet.uyarilar) || []) {
      if (UYARI_METNI[x.tur]) l.push({ anahtar: 'uyari:' + x.id, tur: x.tur, siparis_id: x.siparis_id, dukkan: x.dukkan, mahalle: x.mahalle, kaynak_no: x.kaynak_no, kisa_no: x.kisa_no });
    }
    return l.map((u) => ({ ...u, ...UYARI_METNI[u.tur](u.kisa_no || u.kaynak_no || '') }));
  }
  /** Gösterilecek ilk tam ekran uyarı (bu telefonda "GÖRDÜM" denenler hariç) ya da null */
  function ekranUyarisi(ozet, kapatilan = new Set()) {
    return ekranUyarilari(ozet).find((u) => !kapatilan.has(u.anahtar)) || null;
  }
  /** "GÖRDÜM"ün merkeze gidecek çağrısı: iptal:<sipariş> → defter_iptal_gordum, uyari:<no> → defter_uyari_gordum */
  function gordumCagrisi(anahtar) {
    const m = /^(iptal|uyari):(.+)$/.exec(String(anahtar || ''));
    if (!m) return null;
    return m[1] === 'iptal' ? { fn: 'defter_iptal_gordum', args: { p_siparis: m[2] } } : { fn: 'defter_uyari_gordum', args: { p_uyari: Number(m[2]) } };
  }

  /** Ana ekranın üst uyarıları (ozet: defter_kurye_ozet) */
  function uyarilar(ozet, { bekleyenSayi = 0, cevrimdisi = false } = {}) {
    const u = [];
    if (cevrimdisi) u.push({ tur: 'kirmizi', metin: `İnternet yok${bekleyenSayi ? ` — ${bekleyenSayi} işlem gönderilmeyi bekliyor` : ''}. Yeni sipariş alınamaz.` });
    else if (bekleyenSayi) u.push({ tur: 'sari', metin: `${bekleyenSayi} işlem gönderiliyor…` });
    if (!ozet) return u;
    if (ozet.kilitli) u.push({ tur: 'kirmizi', metin: `Kilitli: ${ozet.kilit_nedeni || 'yöneticinizi arayın'}. Yeni sipariş alamazsınız.` });
    if (ozet.fis_bekleyen && ozet.fis_bekleyen.length) u.push({ tur: 'kirmizi', metin: 'Fiş fotoğrafı bekleniyor: fotoğraf gelene kadar teslim sayılmaz ve yeni sipariş alamazsınız.' });
    // 09.11: eski nakit eşiği uyarısı (yöneticiye teslim) kalktı; para işletmeye verilir, nakit borcu şeridi ve hatırlatması var
    if (ozet.aktif_paket >= ozet.paket_siniri) u.push({ tur: 'sari', metin: `${ozet.aktif_paket} paketiniz var (sınır ${ozet.paket_siniri}): yeni sipariş alamazsınız.` });
    return u;
  }

  /** "ALIYORUM" sonucunun kuryeye gösterilecek yazısı */
  function almaYazisi(r) {
    const s = r && r.sonuc;
    return {
      aldiniz: 'Aldınız.',
      baskasi_aldi: `${(r && r.kim) || 'Başka bir kurye'} aldı.`,
      sinir: `Paket sınırınız dolu (${r && r.aktif}/${r && r.sinir}).`,
      kilitli: `Kilitlisiniz: ${(r && r.neden) || 'yöneticinizi arayın'}.`,
      fis_bekleniyor: 'Önce bekleyen fiş fotoğrafını gönderin.',
      mesaide_degil: 'Önce "Mesaideyim"i açın.',
      atanmamis: 'Bu dükkâna atanmamışsınız.',
      iptal: 'Sipariş iptal edildi.',
      bitti: 'Sipariş teslim edilmiş.',
      yok: 'Sipariş bulunamadı.',
    }[s] || 'Alınamadı.';
  }

  /** Giriş kodu: 8 karakter, karışan harf/rakam yok (0 O 1 I L); "K7PQ-4XMR" ya da "k7pq4xmr" kabul */
  function kodDuzelt(k) {
    const t = String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return /^[2-9A-HJKMNP-Z]{8}$/.test(t) ? t.slice(0, 4) + '-' + t.slice(4) : null;
  }

  /** Kuyruktaki adımın merkezden gelen sonucu → kuryeye yazı (tamam / tekrar ise null) */
  function adimYazisi(sonuc) {
    if (!sonuc || !sonuc.sonuc || sonuc.sonuc === 'tamam' || sonuc.tekrar) return null;
    if (['aldi', 'eklendi', 'zaten', 'zaten_kapali', 'kart_degil'].includes(sonuc.sonuc)) return null; // POS (06.11): sessiz
    return {
      baskasinin: 'Bu POS sende görünmüyor (başka kuryede).',
      yok: 'POS kaydı bulunamadı.',
      fis_gerekli: 'Teslim kaydedilmedi: önce fiş fotoğrafı.',
      yetki_yok: 'Bu sipariş artık sizde değil (yönetici geri almış olabilir).',
      iptal: 'Sipariş iptal edilmiş.',
      gecersiz_gecis: 'İşlem yapılamadı (sipariş durumu değişmiş).',
      neden_gecersiz: 'Teslim edemedim: neden seçilmedi.',
      aciklama_gerekli: 'Teslim edemedim: açıklama yazılmadı.',
      foto_buyuk: 'Fotoğraf çok büyük, tekrar çekin.',
      hata: 'İşlem yapılamadı: ' + (sonuc.mesaj || ''),
    }[sonuc.sonuc] || 'İşlem yapılamadı.';
  }

  // ------------------------------------------------------------------ iki yollu bildirim (04.11)
  // Telefondaki asıl uygulama Java'da (Gosterilenler.java, SinyalServisi.java); burası aynı kuralların derlemesiz denenen
  // kopyası. tests/kurye-app-v1/yerel.test.js sabitlerin Java ile aynı olduğuna bakar.
  const GOSTERILEN_SURE_MS = 12 * 60 * 60 * 1000; // "gösterilenler" listesi: son 12 saat
  const GOSTERILEN_EN_FAZLA = 300; // en çok 300 anahtar
  const SORGU_ARALIK_MS = [15000, 30000, 60000]; // art arda hata: 15 → 30 → 60 sn; başarıda 15 sn

  /**
   * Bu anahtar ilk kez mi geliyor? liste = { anahtar: zaman } (eklenme sırasıyla). FCM de sorgu da önce buraya bakar:
   * listede yoksa eklenir ve gösterilir; varsa geçilir. Eskiler (12 saat) atılır; 300'ü aşarsa en eski atılır.
   */
  function gosterilen(liste, anahtar, simdi = Date.now()) {
    const yeni = {};
    for (const [k, z] of Object.entries(liste || {})) if (typeof z === 'number' && simdi - z < GOSTERILEN_SURE_MS) yeni[k] = z;
    if (!anahtar) return { yeni: true, liste: yeni }; // anahtarsız iş (olmamalı): gösterilir, listeye girmez
    if (Object.prototype.hasOwnProperty.call(yeni, anahtar)) return { yeni: false, liste: yeni };
    yeni[anahtar] = simdi;
    const anahtarlar = Object.keys(yeni);
    for (let i = 0; anahtarlar.length - i > GOSTERILEN_EN_FAZLA; i++) delete yeni[anahtarlar[i]];
    return { yeni: true, liste: yeni };
  }

  /** FCM mesajının anahtarı: merkezin verdiği "anahtar" (k<kuyruk no>); eski gönderici vermezse mesajdan üretilir */
  function fcmAnahtari(d) {
    if (d && d.anahtar) return String(d.anahtar);
    const x = d || {};
    return `fcm:${x.tur || ''}/${x.siparis_id || ''}/${x.surum || ''}/${x.asama || x.uyari || ''}`;
  }

  /** Sorgu aralığı: başarıda merkezin dediği (10–60 sn arası; yoksa 15 sn); 1 hata → 30 sn, 2+ art arda hata → 60 sn */
  function sorguAraligi(hataSayisi, merkezSn) {
    if (hataSayisi > 0) return SORGU_ARALIK_MS[Math.min(hataSayisi, SORGU_ARALIK_MS.length - 1)];
    const sn = Number(merkezSn);
    return sn >= 10 && sn <= 60 ? sn * 1000 : SORGU_ARALIK_MS[0];
  }

  /** Siparişin gösterilen no'su (05.11): dükkânın gördüğü kısa no ("#4926", "#…8952"); yoksa defterdeki kaynak no */
  function siparisNo(s) {
    const n = (s && (s.kisa_no || s.kaynak_no)) || '';
    return n ? '#' + n : '';
  }

  // ------------------------------------------------------------------ arayüz v2 (05.11): görev kartı, teklif, varış süresi
  const VARIS_VARSAYILAN = { secenekler: [5, 10, 15, 20, 25], adim: 5, tolerans: 5 };
  /** Varış ayarı (defter_kurye_ozet.varis_ayar; panelden). Eski merkezde yoksa 5/10/15/20/25, adım 5, tolerans 5 */
  function varisAyari(ozet) {
    const v = (ozet && ozet.varis_ayar) || {};
    const s = (Array.isArray(v.secenekler) ? v.secenekler : []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
    const sayi = (x, vs) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : vs);
    return { secenekler: s.length >= 2 ? s : VARIS_VARSAYILAN.secenekler.slice(), adim: sayi(v.adim, VARIS_VARSAYILAN.adim), tolerans: sayi(v.tolerans, VARIS_VARSAYILAN.tolerans) };
  }
  /**
   * Görev kartındaki varış satırı. s.varis_hedef yoksa null.
   * Dönüş: { kalan, gec, gecKaldi, metin } — süre varken "7 dk kaldı", tolerans içinde "süre doldu", sonra "6 dk geç kaldın"
   */
  function varisDurumu(s, ayar, simdi = Date.now()) {
    const h = s && s.varis_hedef ? new Date(s.varis_hedef).getTime() : NaN;
    if (!Number.isFinite(h)) return null;
    const tol = (ayar && Number.isFinite(Number(ayar.tolerans))) ? Number(ayar.tolerans) : VARIS_VARSAYILAN.tolerans;
    const kalan = Math.ceil((h - simdi) / 60000), gec = Math.max(0, Math.floor((simdi - h) / 60000));
    if (kalan > 0) return { kalan, gec: 0, gecKaldi: false, metin: `${kalan} dk kaldı` };
    if (gec <= tol) return { kalan: 0, gec, gecKaldi: false, metin: 'süre doldu' };
    return { kalan: 0, gec, gecKaldi: true, metin: `${gec} dk geç kaldın` };
  }
  /** Ödeme kutusu: nakit (turuncu) / kart (POS) / online. Tutar: kapıda alınacak varsa o, yoksa sipariş tutarı */
  function paraKutusu(s) {
    const t = Number(s && s.kapida_tahsil) > 0 ? s.kapida_tahsil : s && s.tutar;
    if (s && s.odeme === 'nakit') return { tur: 'nakit', baslik: 'Kapıda nakit al', alt: 'para üstü hazırla', tutar: t };
    if (s && (s.odeme === 'kapida_kart' || s.odeme === 'yemek_karti')) return { tur: 'kart', baslik: s.odeme === 'yemek_karti' ? 'Kapıda yemek kartı' : 'Kapıda kart ile al', alt: s.odeme === 'yemek_karti' ? 'telefondan NFC / QR · POS gerekmez' : 'POS cihazını unutma', tutar: t };
    if (s && s.odeme === 'online') return { tur: 'online', baslik: 'Online ödendi', alt: 'para alma', tutar: s.tutar };
    return { tur: 'online', baslik: 'Ödeme bilinmiyor', alt: 'dükkâna sor', tutar: s && s.tutar };
  }
  /** Görev adımı (üstteki 3 çizgi): 0 dükkâna git, 1 paketi al, 2 teslim et */
  const GOREV_ADIM = { alindi: 0, restoranda: 1, yolda: 2 };
  const KAYNAK_ADI = { trendyol: 'Trendyol Go', getir: 'Getir', yemeksepeti: 'Yemeksepeti', migros: 'Migros Yemek', telefon: 'Telefon', jettakip: 'JetTakip' };
  /** Teklif neden alınamaz? null = alınabilir. Sıra: bağlantı, vardiya, kilit, fiş, paket sınırı */
  function alamazNedeni(ozet, { cevrimdisi = false } = {}) {
    if (cevrimdisi) return 'İnternet yok · sipariş alınamaz';
    if (!ozet) return 'Bağlanıyor…';
    if (!ozet.mesaide) return 'Vardiya kapalı';
    if (ozet.kilitli) return `Kilitlisiniz: ${ozet.kilit_nedeni || 'yöneticinizi arayın'}`;
    if ((ozet.fis_bekleyen || []).length) return 'Önce bekleyen fiş fotoğrafını gönderin';
    if (Number(ozet.aktif_paket) >= Number(ozet.paket_siniri)) return `Paket sınırı dolu (${ozet.aktif_paket}/${ozet.paket_siniri})`;
    return null;
  }

  // ------------------------------------------------------------------ teklif geri sayımı (06.11)
  // Merkez (defter_siparisler, 20261106220000_teklif_suresi.sql) her teklifte panelin "Sipariş kimse almazsa" ayarına göre
  // teklif_t0 (ilk bildirim), genis_zaman (diğer kuryelere açılma), yonetici_zaman (yöneticiye düşme) verir. Halka sıradaki
  // adıma kadar döner; adım geçince bir sonrakine (aynı halka baştan). Eski merkezde alan yoksa null (halka yok).
  const zamanOku = (x) => { const v = x ? Date.parse(x) : NaN; return Number.isFinite(v) ? v : null; };
  const sureYazisi = (sn) => (sn >= 60 ? `${Math.floor(sn / 60)}:${String(sn % 60).padStart(2, '0')}` : String(sn));
  /** Dönüş: { kalan (sn), oran (0..1, halkada kalan), sayi ("45" / "1:45"), alt, kirmizi, bitti } ya da null */
  function teklifSayaci(s, simdi = Date.now()) {
    const t0 = zamanOku(s && s.teklif_t0);
    if (t0 == null) return null;
    const adimlar = [];
    const g = zamanOku(s.genis_zaman), y = zamanOku(s.yonetici_zaman);
    if (g != null && !s.genis) adimlar.push({ an: g, alt: 'sonra diğer kuryelere de açılır', bitti: 'Diğer kuryelere de açıldı' });
    if (y != null) adimlar.push({ an: y, alt: 'sonra yöneticiye düşer', bitti: 'Yöneticiye bildirildi' });
    adimlar.sort((a, b) => a.an - b.an);
    let bas = t0;
    for (const a of adimlar) {
      if (simdi < a.an) {
        const kalan = Math.ceil((a.an - simdi) / 1000);
        const oran = Math.max(0, Math.min(1, (a.an - simdi) / Math.max(1000, a.an - bas)));
        return { kalan, oran, sayi: sureYazisi(kalan), alt: (kalan < 60 ? 'sn ' : '') + a.alt, kirmizi: kalan <= 10, bitti: false };
      }
      bas = Math.max(bas, a.an);
    }
    if (adimlar.length) return { kalan: 0, oran: 0, sayi: '0', alt: adimlar[adimlar.length - 1].bitti, kirmizi: true, bitti: true };
    if (s.yoneticide) return { kalan: 0, oran: 0, sayi: '0', alt: 'Yöneticiye bildirildi', kirmizi: true, bitti: true };
    return null;
  }
  /** Merkez saati ile telefon saati farkı (ms). simdi = Date.now() + fark */
  const saatFarki = (merkezSaati, yerel = Date.now()) => { const m = zamanOku(merkezSaati); return m == null ? 0 : m - yerel; };

  // ------------------------------------------------------------------ işletme notu (06.11)
  // İşletme programdan tek dokunuşla hazır not gönderir ("Paket hazır", "5 dk daha", "Ürün eksik, ara"). Telefon kısa sesli
  // bildirim alır; görev kartında en son not küçük satır olarak durur. s.notlar: merkezden son 3 not (en yeni önce).
  /** Dönüş: { metin, saat, eski (daha önceki not sayısı) } ya da null */
  function isletmeNotu(s) {
    const l = (s && Array.isArray(s.notlar) ? s.notlar : []).filter((n) => n && n.metin);
    if (!l.length) return null;
    const z = zamanOku(l[0].zaman);
    return { metin: String(l[0].metin), saat: z == null ? '' : new Date(z).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }), eski: l.length - 1 };
  }

  // ------------------------------------------------------------------ vardiyayı bitir (06.11)
  // Elinde alınmış / dükkânda / yoldaki paket varken vardiya BİTMEZ (düğme yok, açıklama + Tamam). POS sende ise sadece uyarı.
  /** Dönüş: { engel: paket sayısı (0 = bitebilir), posUyari: [işletme adları] } */
  // Karar 07.11: POS kuryedeyken de vardiya BİTMEZ (işletme gün sonu Z raporu için POS'a muhtaç); kaçış: panelde yönetici
  // "POS iade edildi". Dönüş: engel (elindeki paket sayısı), posEngel (POS'u sende olan işletmeler), bitirilebilir
  function bitirDurumu(ozet, benim = [], poslar = []) {
    const aktif = (benim || []).filter((s) => ['alindi', 'restoranda', 'yolda'].includes(s && s.durum)).length;
    const engel = Math.max(aktif, Number(ozet && ozet.aktif_paket) || 0);
    const posEngel = [...new Set((poslar || []).map((p) => p.dukkan).filter(Boolean))];
    return { engel, posEngel, posUyari: posEngel, bitirilebilir: engel === 0 && posEngel.length === 0 };
  }

  // ------------------------------------------------------------------ "Şimdi değil" sonrası tekrar (07.11)
  // Merkez "kimse almadı" bildirimini tekrar_sn'de bir (ilk bildirimden), tekrar_son'a kadar tekrarlar; diğer kuryelere açılınca
  // (genis_zaman) atanmış kuryelere de bir kez daha çalar. "Şimdi değil" denen teklif, telefonun bir sonraki çaldığı ana kadar
  // gizli kalır; o an ekranda yeniden açılır (çalan telefonda boş ekran olmasın). Eski merkez (alan yok): 60 sn, açılmaya kadar.
  // 07.11 gece (karar "alınmadığı her 2 dakikada bir çalsın"): 1. tekrar tekrar_sn'de, sonrakiler her cal_aralik_sn'de bir
  // (vars. 120), tekrar_son'a (ilk + 30 dk) kadar; yöneticiye düştükten sonra da. cal_aralik_sn yoksa (eski merkez) tekrar_sn'de bir.
  /** "sonra"dan (ms) sonraki ilk çalma anı (ms) ya da null (artık çalmaz) */
  function sonrakiHatirlatma(s, sonra) {
    const t0 = zamanOku(s && s.teklif_t0);
    const g = zamanOku(s && s.genis_zaman);
    const aday = [];
    const n = s && s.tekrar_sn === undefined ? 60 : Number(s && s.tekrar_sn);
    const ar = s && s.cal_aralik_sn != null ? Number(s.cal_aralik_sn) : n;
    const son = s && s.tekrar_son !== undefined ? zamanOku(s.tekrar_son) : (g != null ? g : zamanOku(s && s.yonetici_zaman));
    if (t0 != null && Number.isFinite(n) && n > 0 && Number.isFinite(ar) && ar > 0) {
      for (let k = 1; k <= 99; k++) {
        const t = t0 + (n + (k - 1) * ar) * 1000;
        if (son != null && t >= son) break;
        if (t > sonra) { aday.push(t); break; }
      }
    }
    if (g != null && g > sonra && !(s && s.genis)) aday.push(g);
    return aday.length ? Math.min(...aday) : null;
  }
  /** Teklif "Şimdi değil" ile gizli mi? gecildi: basıldığı an (ms) ya da yok */
  function teklifGizli(s, gecildi, simdi = Date.now()) {
    if (gecildi == null) return false;
    const t = sonrakiHatirlatma(s, gecildi);
    return t == null || simdi < t;
  }

  // ------------------------------------------------------------------ POS cihazı (06.11): docs/kurye-app/POS-TAKIBI-PLANI.md
  // Karar 04.11: POS takibi SADECE kapıda kredi / banka kartında. Yemek kartı NFC / QR ile telefondan alınır, POS taşınmaz.
  const KARTLI = new Set(['kapida_kart']);
  const kartliMi = (s) => Boolean(s && KARTLI.has(s.odeme));
  const POS_ESIK_VARSAYILAN = 20;
  /** Hatırlatma eşiği (dk; panelden, defter_kurye_ozet.pos_esik_dk). Eski merkezde yoksa 20 */
  function posEsigi(ozet) {
    const n = Number(ozet && ozet.pos_esik_dk);
    return Number.isFinite(n) && n > 0 ? n : POS_ESIK_VARSAYILAN;
  }
  const ACIK_DURUM = new Set(['alindi', 'restoranda', 'yolda']);

  /**
   * Kuryedeki POS'lar: merkezdeki açık oturumlar (ozet.poslar) + kuyrukta bekleyen "POS'u aldım"lar − kuyrukta bekleyen iadeler
   * (internet yokken de şerit doğru görünsün). benim: defter_siparisler.benim. Kuyruk işleri:
   *   { tur: 'pos_aldi', siparis, dukkan, ikinci, eylem, eklendi }   { tur: 'pos_iade', siparis, pos_anahtar, args: { p_acilis } }
   * Dönüş: [{ anahtar, acilis_id, dukkan, pos, baslangic, siparisler: [id], bekleyen: [id] (teslim edilmemiş), yerel }]
   */
  function poslar(ozet, kuyrukIsleri = [], benim = []) {
    const l = ((ozet && ozet.poslar) || []).map((p) => ({
      anahtar: 'a' + p.acilis_id, acilis_id: p.acilis_id, dukkan: p.dukkan, pos: p.pos, baslangic: p.baslangic,
      siparisler: (p.siparisler || []).map((x) => x.id), yerel: false,
    }));
    for (const x of kuyrukIsleri) {
      if (x.tur !== 'pos_aldi' || l.some((p) => p.siparisler.includes(x.siparis))) continue;
      const ayni = !x.ikinci && l.find((p) => p.dukkan === x.dukkan);
      if (ayni) ayni.siparisler.push(x.siparis);
      else l.push({ anahtar: 'y' + x.eylem, acilis_id: null, dukkan: x.dukkan, pos: 'POS', baslangic: new Date(x.eklendi || Date.now()).toISOString(), siparisler: [x.siparis], yerel: true });
    }
    const iadeler = kuyrukIsleri.filter((x) => x.tur === 'pos_iade');
    const kalan = l.filter((p) => !iadeler.some((x) => x.pos_anahtar === p.anahtar || (x.args && x.args.p_acilis != null && x.args.p_acilis === p.acilis_id)
                                                    || (x.siparis && p.siparisler.includes(x.siparis))));
    return kalan.map((p) => ({
      ...p,
      bekleyen: p.siparisler.filter((id) => {
        const s = (benim || []).find((b) => b.id === id);
        return s && ACIK_DURUM.has(tahminiDurum(s, kuyrukIsleri.filter((k) => k.siparis === id)));
      }),
    }));
  }

  /** Kaç dakikadır kuryede, eşik aşıldı mı; şerit yazısı. Eşik aşılınca kırmızı */
  function posSeridi(p, esik = POS_ESIK_VARSAYILAN, simdi = Date.now()) {
    const dk = Math.max(0, Math.floor((simdi - new Date(p.baslangic).getTime()) / 60000));
    const asti = dk >= esik;
    return { dk, asti, renk: asti ? 'kirmizi' : 'turuncu', metin: `POS sende · ${p.dukkan} · ${dk} dk`, alt: asti ? 'Süre doldu: dükkâna geri götür' : (p.bekleyen && p.bekleyen.length ? 'teslimden sonra dükkâna geri götür' : 'iade etmek için dokun') };
  }

  /**
   * "Paketi aldım"dan sonra sorulacak POS sorusu. null = sorulmaz (kartlı değil ya da bu sipariş zaten bir POS'ta).
   * 'ilk': "İşletmenin POS cihazını aldın mı?"  'ayni': "POS zaten sende; bu sipariş de aynı POS ile mi?"
   */
  function posSorusu(s, liste = []) {
    if (!kartliMi(s) || liste.some((p) => p.siparisler.includes(s.id))) return null;
    const ayni = liste.find((p) => p.dukkan === s.dukkan);
    return ayni ? { tur: 'ayni', pos: ayni } : { tur: 'ilk', pos: null };
  }

  /** Teklif başka işletmeden ve kuryede bir POS varsa uyarı (ALIYORUM engellenmez) */
  function teklifPosUyarisi(teklif, liste = []) {
    const baska = [...new Set(liste.filter((p) => p.dukkan !== (teklif && teklif.dukkan)).map((p) => p.dukkan))];
    return baska.length ? `POS sende: ${baska.join(', ')} · iade etmeyi unutma` : null;
  }

  /** İade için merkeze gidecek değerler: oturum no (biliniyorsa) + oturumdaki ilk sipariş (internet yokken alınan için) */
  const posIadeArgs = (p) => ({ p_acilis: p.acilis_id == null ? null : p.acilis_id, p_siparis: p.siparisler[0] || null });

  // ------------------------------------------------------------------ nakit borcu (08.11; NAKIT-PLANI.md)
  /** Yönelme eki (sade kural: son ünlü + kaynaştırma): "Deneme Bufe" → "Deneme Bufe'ye", "Waffle Evim" → "Waffle Evim'e" */
  function yeEki(ad) {
    const s = String(ad || '').trim();
    if (!s) return s;
    const kucuk = s.toLocaleLowerCase('tr-TR');
    const unluler = kucuk.match(/[aeıioöuü]/g);
    const son = unluler ? unluler[unluler.length - 1] : 'e';
    return `${s}'${/[aeıioöuü]$/.test(kucuk) ? 'y' : ''}${'aıou'.includes(son) ? 'a' : 'e'}`;
  }
  /** Kapıda nakit mi (soru sorulur): ödeme nakit ve kapıda alınacak tutar > 0 */
  const nakitMi = (s) => Boolean(s) && s.odeme === 'nakit' && Number(s.kapida_tahsil != null ? s.kapida_tahsil : s.tutar) > 0;
  /**
   * Borçlar: merkezin listesi (defter_nakit_durum.borclar) + internetsiz kuyrukta bekleyen cevaplar / "Parayı verdim"ler.
   * Dönüş: [{ dukkan_id, dukkan, bakiye, bekleyen, acik }] (bakiye 0 ve bekleyen 0 olan çıkar).
   */
  function nakitBorclar(nakit, bekleyen = []) {
    const m = new Map();
    for (const b of (nakit && nakit.borclar) || []) m.set(b.dukkan_id, { dukkan_id: b.dukkan_id, dukkan: b.dukkan, bakiye: Number(b.bakiye) || 0, bekleyen: Number(b.bekleyen) || 0, itirazli: Number(b.itirazli) || 0 });
    for (const x of bekleyen) {
      if (x.tur !== 'nakit_yanit' && x.tur !== 'nakit_verdim') continue;
      // İşletme kimliği bilinmiyorsa (ilk borç, internet yok) aynı adlı satır; yoksa geçici "ad:" anahtarı
      const anahtar = x.dukkan_id || ([...m.values()].find((b) => b.dukkan === x.dukkan) || {}).dukkan_id || (x.dukkan ? 'ad:' + x.dukkan : null);
      if (!anahtar) continue;
      const b = m.get(anahtar) || { dukkan_id: anahtar, dukkan: x.dukkan || '', bakiye: 0, bekleyen: 0, itirazli: 0 };
      if (x.tur === 'nakit_yanit' && x.verdi === false) b.bakiye += Number(x.tutar) || 0;
      if (x.tur === 'nakit_verdim') b.bekleyen = Math.max(b.bekleyen, b.bakiye);
      m.set(anahtar, b);
    }
    return [...m.values()].map((b) => ({ ...b, acik: Math.max(0, b.bakiye - b.bekleyen) })).filter((b) => b.bakiye !== 0 || b.bekleyen > 0);
  }
  /** "Parayı verdim" gönderilebilir mi: açık borç var ve işletme kimliği merkezden gelmiş (geçici "ad:" değil) */
  const nakitVerilebilir = (b) => Boolean(b && b.acik > 0 && !String(b.dukkan_id).startsWith('ad:'));
  /** Üst şerit "İşletmelere borcum": eksi bakiye (işletme kuryeye borçlu) toplamdan düşmez */
  const nakitToplam = (l = []) => l.reduce((t, b) => t + Math.max(0, b.bakiye), 0);
  /**
   * Turuncu şerit: "<işletme>'ye X TL borcun" + alt satır; eksi bakiye: "<işletme> sana X TL borçlu".
   * 09.11: işletme "almadım / eksik aldım" dediyse (itirazli) "X TL anlaşmazlık · yönetici çözecek".
   */
  function nakitSeridi(b) {
    if (b.bakiye < 0) return { metin: `${b.dukkan} sana ${para(-b.bakiye)} borçlu`, alt: 'Peşin verdiğin sipariş iptal oldu · yöneticine söyle' };
    const itirazli = Number(b.itirazli) || 0;
    return {
      metin: `${yeEki(b.dukkan)} ${para(b.bakiye)} borcun`,
      alt: itirazli > 0 ? `${para(itirazli)} anlaşmazlık · işletme "almadım / eksik" dedi, yönetici çözecek`
        : b.acik <= 0 ? `${para(b.bekleyen)} onay bekliyor · işletme "aldım" deyince kalkar`
        : b.bekleyen > 0 ? `${para(b.bekleyen)} onay bekliyor · kalanı verince "Parayı verdim"` : 'Parayı verince "Parayı verdim"i kaydır',
    };
  }
  /**
   * "Bu siparişin parasını işletmeye şimdi verdin mi?" sorulmalı mı: kapıda nakit, paket kuryede (yolda), cevap yok
   * (merkezde de, kuyrukta da). nakit: defter_nakit_durum (yanitlar).
   */
  function nakitSorusu(s, nakit, bekleyen = []) {
    if (!nakitMi(s)) return false;
    if (nakit && nakit.yanitlar && nakit.yanitlar[s.id]) return false;
    if (nakit && Array.isArray(nakit.sorulacak) && !nakit.sorulacak.includes(s.id)) return false; // borç zaten yazılı (ör. devirde ilk kuryede)
    if (bekleyen.some((x) => x.tur === 'nakit_yanit' && x.siparis === s.id)) return false;
    return tahminiDurum(s, bekleyen.filter((x) => x.siparis === s.id)) === 'yolda';
  }

  /**
   * Cevapsız nakit soruları (29.12): merkezin "sorulacak" listesi teslim edileni içermez, bu yüzden yolda sorulan sipariş
   * cevap merkeze yazılana kadar telefonda tutulur (kimlik, işletme adı, tutar; müşteri bilgisi ve sipariş no YOK).
   * kayit: [{ id, dukkan, tutar, z, teslim }]. Dönüş: { kayit: yeni hali, soru: şimdi sorulacak ilk kayıt | null }.
   * Unutulur: merkezde cevap var / teslim edilmeden elinden çıktı (iptal, devir) / 3 günden eski.
   */
  const NAKIT_SORU_SAKLA_MS = 3 * 864e5;
  function nakitSoruKaydi({ kayit = [], benim = [], nakit = null, bekleyen = [], simdi = Date.now() }) {
    if (!nakit) return { kayit, soru: null };
    const m = new Map(kayit.filter((x) => x && x.id && simdi - Number(x.z || 0) < NAKIT_SORU_SAKLA_MS).map((x) => [x.id, x]));
    const isler = bekleyen.filter((x) => x.tur !== 'nakit_yanit' && x.tur !== 'teslim'); // teslim kuyruktayken de sorulur
    const yolda = (s) => nakitSorusu(s, nakit, isler);
    for (const s of benim) if (yolda(s) && !m.has(s.id)) m.set(s.id, { id: s.id, dukkan: s.dukkan, tutar: Number(s.kapida_tahsil != null ? s.kapida_tahsil : s.tutar) || 0, z: simdi });
    const yanitlar = nakit.yanitlar || {};
    const l = [...m.values()].filter((x) => !yanitlar[x.id] && (x.teslim || benim.some((s) => s.id === x.id && yolda(s))));
    return { kayit: l, soru: l.find((x) => !bekleyen.some((y) => y.tur === 'nakit_yanit' && y.siparis === x.id)) || null };
  }
  /** Bu telefon siparişi teslim etti: listeden düşse de soru unutulmaz */
  const nakitTeslimIsaretle = (kayit, id) => kayit.map((x) => (x.id === id ? { ...x, teslim: true } : x));

  /**
   * "Müşteriyi ara" (07.11): defterdeki müşteri telefonundan tel: adresi.
   * Trendyol / Getir maskeli numara + kod: program "0212 000 34 03 — arayınca kod: 10000000001" yazar → "tel:02120003403,10000000001"
   * (virgül: telefon ~2 sn bekler, sonra kodu kendisi tuşlar). Hazır "numara,kod" da olur. Birden çok numara ("a / b") → ilki.
   * Boşluk, tire, parantez temizlenir; numara 7 haneden kısaysa null. Hiçbir şey saklanmaz (sadece ekranda kurulur).
   */
  function aramaBilgisi(tel) {
    const t = String(tel == null ? '' : tel).trim();
    if (!t) return null;
    let ham = t, kod = null;
    const m = /^(.*?)[\s—–-]*arayınca\s+kod\s*:?\s*([\d\s]+)$/i.exec(t) || /^([^,]*?),\s*([\d\s]+)$/.exec(t);
    if (m) { ham = m[1]; kod = m[2].replace(/\D/g, '') || null; }
    ham = ham.split('/')[0];
    const numara = (ham.trim().startsWith('+') ? '+' : '') + ham.replace(/\D/g, '');
    if (numara.replace('+', '').length < 7) return null;
    if (kod && kod.length > 20) kod = null;
    return { href: `tel:${numara}${kod ? ',' + kod : ''}`, numara, kod };
  }

  /** Bildirim yolu yazısı (Hazırlık ve panel) */
  function bildirimYoluYazisi(yol) {
    return { 'fcm+sorgu': 'FCM + sorgu', sorgu: 'sadece sorgu', web: 'iPhone (web)' }[yol] || '?';
  }

  // ------------------------------------------------------------------ web uygulaması (iPhone adım 5–6, 09.11)
  /** iOS sürümü: "iPhone OS 16_4" → { ana: 16, alt: 4, yazi: '16.4', yeterli: true }. Web bildirimi iOS 16.4 ve üstünde. */
  function iosSurumu(ua) {
    const m = /(?:iPhone|iPad|iPod)[^)]*? OS (\d+)[_.](\d+)/.exec(String(ua || ''));
    if (!m) return null;
    const ana = Number(m[1]), alt = Number(m[2]);
    return { ana, alt, yazi: `${ana}.${alt}`, yeterli: ana > 16 || (ana === 16 && alt >= 4) };
  }
  /**
   * Kurye web bildirimi durumu → { kod, metin, dugme } (dugme: 'ac' | null). iPhone'da bildirim sadece ana ekrana
   * eklenmiş uygulamada ve bir düğmeye dokununca istenir. abone: bu tarayıcıda abonelik var VE merkez kayıtlı diyor.
   */
  function webBildirimDurumu({ destek, ios, iosSurum, standalone, izin, vapid, abone }) {
    if (ios && iosSurum && !iosSurum.yeterli) {
      return { kod: 'eski_ios', metin: `Bu iPhone'da iOS ${iosSurum.yazi} var. Sipariş bildirimi için iOS 16.4 ve üstü gerekir: Ayarlar → Genel → Yazılım Güncelleme.`, dugme: null };
    }
    if (ios && !standalone) {
      return { kod: 'ana_ekran', metin: 'Önce Ana Ekrana Ekle: Safari\'de alttaki Paylaş düğmesine (kare ve yukarı ok) dokunun → "Ana Ekrana Ekle" → Ekle. Sonra ana ekrandaki "JT Kurye" simgesinden açıp kodla giriş yapın.', dugme: null };
    }
    if (!destek) return { kod: 'destek_yok', metin: 'Bu tarayıcı web bildirimini desteklemiyor. iPhone\'da Safari ile açıp ana ekrana ekleyin.', dugme: null };
    if (!vapid) return { kod: 'merkez_yok', metin: 'Merkezde web bildirimi ayarlı değil. Yöneticinize haber verin; siparişleri görmek için uygulamayı açık tutun.', dugme: null };
    if (izin === 'denied') return { kod: 'reddedildi', metin: 'Bildirim izni reddedilmiş. Ayarlar → Bildirimler → JT Kurye → "Bildirimlere İzin Ver"i açın.', dugme: null };
    if (abone && izin === 'granted') return { kod: 'acik', metin: 'Bildirimler açık: yeni sipariş gelince telefon çalar.', dugme: null };
    return { kod: 'kapali', metin: 'Bildirimler kapalı: uygulama kapalıyken yeni sipariş gelince telefon çalmaz.', dugme: 'ac' };
  }
  /** "#siparis=<uuid>" → uuid (küçük harf) ya da null (bildirime dokununca açılan sipariş) */
  function hashSiparis(h) {
    const m = /(?:^|[#&])siparis=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:&|$)/i.exec(String(h || ''));
    return m ? m[1].toLowerCase() : null;
  }

  /** Uygulama açıkken (web) teklif sesi teklif başına en çok 30 sn (Android ile aynı; 09.11). ms: sadece testte kısaltılır. */
  const TEKLIF_SES_MS = 30 * 1000;
  function teklifSesiCalsin(bas, simdi, ms) {
    const sinir = Number(ms) > 0 ? Number(ms) : TEKLIF_SES_MS;
    return bas != null && simdi - bas < sinir;
  }

  // ------------------------------------------------------------------ konum paylaşımı (harita ilk sürüm, 03.12)
  // Karar (03.12): "uygulama açıkken son görülen konum", 30 sn'de bir; haritayı sadece yönetici görür. iPhone web ve Android
  // AYNI kod (Android arka planı ve iz ikinci sürümde). Merkez: docs/kurye-app/harita-taslak/03_riza_konum.sql
  // (defter_konum_durum / defter_konum_riza / defter_konum). Merkezde bu fonksiyonlar yoksa (bugünkü canlı) hiçbir şey
  // sorulmaz, hiçbir şey gönderilmez. Rıza vermeyen kurye aynen çalışır (K-6); konum telefonda saklanmaz, kuyruğa girmez.
  const KONUM_ARALIK_SN = 30;          // merkez başka değer söylemezse
  const KONUM_DURUM_MS = 5 * 60 * 1000; // rıza durumu en çok bu sıklıkta yeniden okunur
  const KONUM_YOK_MS = 10 * 60 * 1000;  // merkezde yoksa / telefon izni yoksa bu kadar sonra yeniden denenir
  // Rıza ekranı metni. TASLAK: hukukçu görmeden son değil (docs/kurye-app/AYDINLATMA-METNI-TASLAK.md). Metin değişirse
  // merkezde sürüm artırılır (defter_admin_konum_riza_surum) ve buradaki surum da artar: herkese yeniden sorulur.
  const KONUM_RIZA_METNI = {
    surum: 1,
    baslik: 'Konum paylaşımı',
    giris: 'Vardiyadayken konumunu kurye şirketinin yöneticisiyle paylaşmak için iznini istiyoruz.',
    maddeler: [
      ['Ne zaman', 'Sadece vardiyan açıkken ve uygulama ekranda açıkken, yaklaşık 30 saniyede bir. Vardiyayı bitirince ya da uygulamayı kapatınca gönderim durur.'],
      ['Ne için', 'Yöneticinin haritada "kim nerede" görebilmesi ve siparişleri sana daha uygun verebilmesi için.'],
      ['Kim görür', 'Sadece kurye şirketinin yöneticileri. İşletmeler, müşteriler ve diğer kuryeler konumunu görmez.'],
      ['Ne saklanır', 'Yalnızca son görülen konumun ve saati; yenisi gelince eskisinin üzerine yazılır. Vardiyayı bitirince silinir. Teslim ettiğin andaki konumun siparişin kaydına yazılır, o kaydın süresi dolunca kendiliğinden silinir.'],
      ['İzin vermezsen', 'Çalışmaya aynen devam edersin; sadece haritada görünmezsin ve teslim anındaki konumun da kaydedilmez.'],
      ['Geri almak', 'İstediğin zaman Telefon sekmesinden izni geri alabilirsin; son konumun hemen silinir.'],
    ],
    sorumlu: 'Veri sorumlusu: JetPacet. Aydınlatma metninin tamamını yöneticinden isteyebilirsin.',
    kabul: 'Kabul ediyorum',
    red: 'Şimdi değil',
  };

  /** Rıza ekranı kendiliğinden açılsın mı? d: defter_konum_durum cevabı. Hiç sorulmadıysa ya da metin sürümü arttıysa. */
  function konumRizaSorulsun(d, { mesaide = false, buOturumdaSoruldu = false } = {}) {
    if (!d || d.riza || !mesaide || buOturumdaSoruldu) return false;
    if (Number(d.gecerli_surum) > KONUM_RIZA_METNI.surum) return false; // bu uygulamadaki metin eski: merkez kabul etmez → sorma (uygulama güncellenince sorulur)
    if (!d.soruldu) return true;
    return d.riza_surum != null && Number(d.riza_surum) < Number(d.gecerli_surum || 1);
  }
  /** Şimdi konum gönderilsin mi? Rıza + açık vardiya + uygulama ekranda + aralık dolmuş. */
  function konumGonderilsin({ riza, mesaide, gorunur, sonGonderim = 0, simdi = Date.now(), aralikSn = KONUM_ARALIK_SN } = {}) {
    if (!riza || !mesaide || !gorunur) return false;
    const aralik = Math.max(10, Number(aralikSn) || KONUM_ARALIK_SN) * 1000;
    return simdi - sonGonderim >= aralik - 1000;
  }
  /** "Teslim ettim"de konum alınsın mı? Merkezde harita yoksa (durum null) bugünkü gibi alınır; varsa sadece rızalıysa. */
  const teslimKonumuAlinsin = (d) => !d || d.riza === true;

  /**
   * Konum paylaşımı yöneticisi (arayüzden bağımsız). rpc(fn, args): cihaz anahtarını kendisi ekleyen çağrı.
   * konumAl(): Promise<{ latitude, longitude, accuracy } | { hata: 'izin' | 'yok' | 'zaman' }>.
   * Durum: destek null (henüz bilinmiyor) | true | false (merkezde harita yok).
   * Yetenek bayrağı (04.12): tazele({ yetenek }) — merkez kurye özetinde "konum" yeteneğini bildirmiyorsa (bugünkü canlı)
   * rıza durumu HİÇ sorulmaz (eskiden olmayan fonksiyon 10 dk'da bir çağrılıyor, merkez kaydında hata satırı kalıyordu).
   */
  function konumYoneticisi({ rpc, konumAl, simdi = () => Date.now() }) {
    let durum = null, destek = null, sonOkuma = 0, sonGonderim = 0, izinHata = null, izinHataZamani = 0, sonSonuc = null, soruldu = false, mesgul = false, sonMesaide = null;

    async function tazele({ mesaide = false, zorla = false, yetenek = false } = {}) {
      if (!yetenek) { // merkezde harita yok (ya da yönetici kapattı): istek yok, satır yok, konum yok
        durum = null; destek = false; sonOkuma = 0; sonGonderim = 0; sonSonuc = null; izinHata = null; sonMesaide = Boolean(mesaide);
        return null;
      }
      const t = simdi();
      const vardiyaDegisti = sonMesaide !== null && sonMesaide !== Boolean(mesaide);
      sonMesaide = Boolean(mesaide);
      if (!zorla && !vardiyaDegisti && sonOkuma && t - sonOkuma < (destek === false ? KONUM_YOK_MS : KONUM_DURUM_MS)) return durum;
      try {
        durum = await rpc('defter_konum_durum', {});
        destek = Boolean(durum);
        sonOkuma = t;
      } catch (e) {
        if (e && e.cevrimdisi) return durum; // internet yok: eldeki durum kalır, sonra yeniden denenir
        durum = null; destek = false; sonOkuma = t; // merkezde harita yok (ya da cihaz kapalı): sorma, gönderme
      }
      return durum;
    }
    /** Rıza ver (true) / geri al ya da "şimdi değil" (false). Döner: { ok, riza, hata } */
    async function rizaYaz(riza) {
      soruldu = true;
      try {
        const r = await rpc('defter_konum_riza', { p_riza: Boolean(riza), p_surum: KONUM_RIZA_METNI.surum });
        if (r && r.sonuc === 'eski_metin') return { ok: false, riza: Boolean(r.riza), hata: 'eski_metin' };
        durum = { ...(durum || {}), riza: Boolean(r && r.riza), soruldu: true, riza_surum: r && r.riza ? KONUM_RIZA_METNI.surum : null };
        if (!durum.riza) { sonGonderim = 0; sonSonuc = null; }
        izinHata = null;
        return { ok: true, riza: durum.riza };
      } catch (e) {
        return { ok: false, riza: Boolean(durum && durum.riza), hata: e && e.cevrimdisi ? 'cevrimdisi' : 'hata' };
      }
    }
    /** Zamanlayıcıdan çağrılır. Döner: 'bekle' | 'yazildi' | 'izin' | 'konum_yok' | 'cevrimdisi' | merkezin sonucu */
    async function tik({ mesaide = false, gorunur = true } = {}) {
      if (mesgul || !destek || !durum) return 'bekle';
      const t = simdi();
      if (izinHata && t - izinHataZamani < KONUM_YOK_MS) return 'bekle'; // telefon izni yok: ısrar etme
      if (!konumGonderilsin({ riza: durum.riza, mesaide, gorunur, sonGonderim, simdi: t, aralikSn: durum.aralik_sn })) return 'bekle';
      mesgul = true;
      sonGonderim = t;
      try {
        const k = await konumAl();
        if (!k || k.hata) {
          if (k && k.hata === 'izin') { izinHata = 'izin'; izinHataZamani = t; return 'izin'; }
          return 'konum_yok';
        }
        izinHata = null;
        const r = await rpc('defter_konum', { p_lat: k.latitude, p_lng: k.longitude, p_dogruluk: k.accuracy == null ? null : Math.round(k.accuracy), p_zaman: new Date(simdi()).toISOString() });
        sonSonuc = (r && r.sonuc) || null;
        if (sonSonuc === 'riza_yok') durum = { ...durum, riza: false }; // merkezde rıza geri alınmış / metin değişmiş
        return sonSonuc || 'bekle';
      } catch (e) {
        if (!(e && e.cevrimdisi)) { sonOkuma = 0; } // merkez reddetti: durum yeniden okunsun
        sonGonderim = 0; // gidemedi: sıradaki turda yeniden
        return e && e.cevrimdisi ? 'cevrimdisi' : 'hata';
      } finally {
        mesgul = false;
      }
    }
    /** Telefon sekmesindeki satır: { goster, kod, baslik, metin, dugme } */
    function ozet({ mesaide = false } = {}) {
      if (!destek || !durum) return { goster: false };
      if (!durum.riza) {
        const eski = Number(durum.gecerli_surum) > KONUM_RIZA_METNI.surum;
        return { goster: true, kod: 'kapali', baslik: 'Konum paylaşımı kapalı', metin: eski ? 'Konum paylaşımını açmak için uygulamanın yeni sürümü gerekiyor.' : 'Haritada görünmüyorsun. Çalışmana engel değil.', dugme: eski ? null : 'ac' };
      }
      if (izinHata) return { goster: true, kod: 'izin', baslik: 'Telefon konum izni vermedi', metin: 'İzin verdin ama telefon konumu vermiyor. Telefonun ayarlarından JT Kurye için konumu "Uygulamayı kullanırken" yap.', dugme: 'geri' };
      return { goster: true, kod: 'acik', baslik: 'Konum paylaşımı açık', metin: mesaide ? 'Vardiyan açıkken ve uygulama ekrandayken konumun yöneticiye gider.' : 'Vardiya kapalı: şu an konum gönderilmiyor.', dugme: 'geri' };
    }
    return {
      tazele, rizaYaz, tik, ozet,
      durum: () => durum, destek: () => destek, sonSonuc: () => sonSonuc,
      sorulsunMu: ({ mesaide = false } = {}) => destek === true && konumRizaSorulsun(durum, { mesaide, buOturumdaSoruldu: soruldu }),
      soruldu: () => { soruldu = true; },
      sifirla: () => { durum = null; destek = null; sonOkuma = 0; sonGonderim = 0; izinHata = null; sonSonuc = null; soruldu = false; sonMesaide = null; },
    };
  }

  // ------------------------------------------------------------------ bas-konuş (03.12; docs/plan/BAS-KONUS-PLANI.md)
  // Kısa sesli mesaj: basılı tut – konuş – bırak. Tek ortak kanal (vardiyadaki kuryeler + yönetici). Mantık burada
  // (arayüzden ve tarayıcıdan bağımsız; Node'da denenir); mikrofon / hoparlör uygulama.js + ses.js'te.
  /**
   * Merkez bu yeteneği kurdu mu? (defter_kurye_ozet → varis_ayar.yetenek; taslak SQL 20261203080000_yetenek.sql)
   * Bayrak yoksa (bugünkü canlı merkez) uygulama o yeteneğin çağrılarını HİÇ yapmaz: istek yok, hata yok, ekran yok.
   */
  function yetenekVar(ozet, ad) {
    const y = ozet && ozet.varis_ayar && ozet.varis_ayar.yetenek;
    return Boolean(y && typeof y === 'object' && y[ad] === true);
  }
  /** Bas-konuş ayarları — TEK YER. Kayıt biçimi sırası telefon denemesinin sonucuna göre buradan değişir. */
  const SES_AYAR = {
    bicimler: ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'], // sırayla denenir: önce mp4, olmuyorsa webm
    bitHizi: 24000,       // saniyede bit (30 sn ≈ 90 KB). Telefon uymayabilir: boyut sınırı ayrıca denetlenir
    enUzunMs: 30000,      // 30 sn'de kendiliğinden biter ve gönderir
    enKisaMs: 300,        // 0,3 sn'den kısa basış gönderilmez
    enBuyukBayt: 300000,  // merkezin sınırı (300 KB)
    yoklamaMs: 3500,      // "yeni ses var mı" (sadece uygulama ekranda ve vardiya açıkken)
    iptalPx: 70,          // parmak bu kadar yukarı kayınca bırakış = iptal
    ilkCalmaMs: 120000,   // uygulama açılınca sadece son 2 dakikanın sesleri kendiliğinden çalar; eskiler listede bekler
    onbellek: 12,         // bellekte tutulan ses sayısı (diske hiç yazılmaz)
    yokMs: 600000,        // merkez beklenmedik hata verirse 10 dk sorma
  };
  const SES_TURLER = ['audio/mp4', 'audio/aac', 'audio/mpeg', 'audio/webm', 'audio/ogg'];
  /** destekliMi(tur): MediaRecorder.isTypeSupported. Döner: ilk desteklenen biçim; hiçbiri yoksa '' (telefonun varsayılanı) */
  function sesBicimSec(destekliMi, bicimler = SES_AYAR.bicimler) {
    if (typeof destekliMi !== 'function') return '';
    for (const b of bicimler) { try { if (destekliMi(b)) return b; } catch (e) { /* sıradaki */ } }
    return '';
  }
  /** Kaydın türü → merkezin kabul ettiği yalın tür ("audio/webm;codecs=opus" → "audio/webm"); tanınmıyorsa null */
  function sesTur(mime) {
    let t = String(mime || '').toLowerCase().split(';')[0].trim();
    if (t === 'audio/x-m4a' || t === 'audio/m4a' || t === 'video/mp4') t = 'audio/mp4';
    if (t === 'video/webm') t = 'audio/webm';
    return SES_TURLER.includes(t) ? t : null;
  }
  /** Parmak kalkınca ne olsun: 'iptal' (yukarı kaydırdı) | 'kisa' (0,3 sn'den kısa) | 'gonder' */
  function sesBirak({ sureMs = 0, yukariPx = 0 } = {}, ayar = SES_AYAR) {
    if (Number(yukariPx) >= ayar.iptalPx) return 'iptal';
    if (!(Number(sureMs) >= ayar.enKisaMs)) return 'kisa';
    return 'gonder';
  }
  const sesSaniye = (ms) => { const s = Math.max(0, Math.floor(Number(ms || 0) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  /** Kayıt sayacı: "0:07 / 0:30" */
  const sesSayac = (ms, ayar = SES_AYAR) => `${sesSaniye(Math.min(Number(ms) || 0, ayar.enUzunMs))} / ${sesSaniye(ayar.enUzunMs)}`;
  // Yönetici: merkez kısa adını bildiriyorsa o (04.12, karar 5: "Tuti", "Ahmet"); bildirmiyorsa / eski merkezde "Yönetici"
  const sesAd = (m) => (m && m.kim === 'yonetici' ? (m.ad && m.ad !== 'Yonetici' ? String(m.ad) : 'Yönetici') : String((m && m.ad) || 'Kurye'));
  const SES_SONUC = {
    tamam: 'Gönderildi', cevrimdisi: 'Gönderilemedi — internet yok', hata: 'Gönderilemedi', cok_sik: 'Çok sık gönderdin — biraz bekle',
    cok_kisa: 'Basılı tutup konuş', cok_uzun: 'Kayıt çok uzun', cok_buyuk: 'Kayıt çok büyük oldu — daha kısa konuş',
    tur_gecersiz: 'Bu telefonun ses biçimi desteklenmiyor', veri_gecersiz: 'Kayıt bozuk çıktı — yeniden dene', vardiya_kapali: 'Vardiya kapalı — kanal sadece vardiyadayken açık',
  };
  function b64Yaz(bayt) {
    let s = '';
    for (let i = 0; i < bayt.length; i += 0x8000) s += String.fromCharCode.apply(null, bayt.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64Oku(metin) {
    const s = atob(String(metin || ''));
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return a;
  }
  /**
   * Bas-konuş yöneticisi. rpc(fn, args): cihaz anahtarını kendisi ekleyen çağrı.
   * cal({ id, tur, bayt, ad }): Promise<'bitti' | 'durdu' | 'sessiz' | 'calinamadi'>; durdur(): çalanı keser (cal 'durdu' döner).
   * degisti(): ekran yeniden çizilsin. Sesler sadece bellekte durur; uygulama kapanınca gider.
   */
  function sesYoneticisi({ rpc, cal, durdur = () => {}, simdi = () => Date.now(), ayar = SES_AYAR, degisti = () => {} }) {
    let acik = false, sonId = 0, ilk = true, sonYoklama = 0, mesgul = false, yokZamani = 0;
    let mesajlar = [];            // { id, kim, ad, sure_ms, tur, zaman, benim, dinlendi, taze, sonuc }
    let sira = [];                // çalınacak mesaj numaraları
    const onbellek = new Map();   // numara → { tur, bayt }
    let calan = null, elle = null, dongu = false, kayitta = false, sustur = false, kendiliginden = true, bekleyen = null, gonderiyor = false, sonGonderim = null;

    function kes() { if (calan != null) { calan = null; try { durdur(); } catch (e) { /* yok */ } } }
    function kapat() {
      mesajlar = []; sira = []; onbellek.clear(); kes();
      sonId = 0; ilk = true; sonYoklama = 0; bekleyen = null; sonGonderim = null;
    }
    function eskileriAt(sunucuMs, omurDk) {
      const sinir = sunucuMs - (Number(omurDk) > 0 ? Number(omurDk) : 120) * 60000;
      const once = mesajlar.length;
      mesajlar = mesajlar.filter((m) => !(Date.parse(m.zaman) <= sinir));
      if (mesajlar.length !== once) {
        const var_ = new Set(mesajlar.map((m) => m.id));
        sira = sira.filter((id) => var_.has(id));
        for (const id of [...onbellek.keys()]) if (!var_.has(id)) onbellek.delete(id);
      }
      return once - mesajlar.length;
    }
    /**
     * Zamanlayıcıdan (saniyede bir) çağrılır; isteği kendisi seyreltir. Döner: 'kapali' | 'bekle' | 'ayni' | 'yeni' |
     * 'cevrimdisi' | 'hata' | merkezin sonucu. yetenek / mesaide yoksa HİÇ istek yapmaz.
     */
    async function yokla({ yetenek = false, mesaide = false, gorunur = true, sessiz = false, zorla = false } = {}) {
      sustur = Boolean(sessiz);
      if (!yetenek || !mesaide) {
        if (acik) { acik = false; kapat(); degisti(); }
        return 'kapali';
      }
      if (!acik) { acik = true; degisti(); }
      if (!gorunur) return 'bekle';
      const t = simdi();
      if (yokZamani && t - yokZamani < ayar.yokMs) return 'bekle';
      if (mesgul || (!zorla && sonYoklama && t - sonYoklama < ayar.yoklamaMs)) { calSiradaki(); return 'bekle'; }
      mesgul = true;
      sonYoklama = t;
      try {
        const r = await rpc('defter_ses_liste', { p_sonra: sonId });
        if (!acik) return 'kapali'; // cevap beklerken vardiya kapandı
        if (!r || r.sonuc !== 'tamam') {
          if (r && r.sonuc === 'vardiya_kapali') { kapat(); degisti(); }
          return (r && r.sonuc) || 'hata';
        }
        yokZamani = 0;
        const sunucu = Date.parse(r.sunucu) || t;
        const yeni = (Array.isArray(r.mesajlar) ? r.mesajlar : []).filter((m) => m && Number(m.id) > sonId).sort((a, b) => Number(a.id) - Number(b.id));
        for (const m of yeni) {
          const id = Number(m.id);
          sonId = Math.max(sonId, id);
          const benim = Boolean(m.benim);
          const taze = !benim && (!ilk || sunucu - Date.parse(m.zaman) <= ayar.ilkCalmaMs);
          mesajlar.push({ id, kim: m.kim === 'yonetici' ? 'yonetici' : 'kurye', ad: sesAd(m), sure_ms: Number(m.sure_ms) || 0, tur: String(m.tur || ''), zaman: m.zaman, benim, dinlendi: benim, taze, sonuc: null });
          if (taze && kendiliginden) sira.push(id);
        }
        ilk = false;
        const atilan = eskileriAt(sunucu, r.omur_dk);
        if (yeni.length || atilan) degisti();
        calSiradaki();
        return yeni.length ? 'yeni' : 'ayni';
      } catch (e) {
        if (e && e.cevrimdisi) return 'cevrimdisi';
        yokZamani = t; // beklenmedik (bayrak var ama çağrı yok / cihaz kapalı): 10 dk sorma
        return 'hata';
      } finally {
        mesgul = false;
      }
    }
    async function indir(id) {
      if (onbellek.has(id)) return onbellek.get(id);
      const r = await rpc('defter_ses_al', { p_id: id });
      if (!r || r.sonuc !== 'tamam' || !r.veri_base64) return null;
      const v = { tur: sesTur(r.tur) || String(r.tur || ''), bayt: b64Oku(r.veri_base64) };
      onbellek.set(id, v);
      while (onbellek.size > ayar.onbellek) onbellek.delete(onbellek.keys().next().value);
      return v;
    }
    /** Sıradaki sesleri art arda çalar. Kayıt sırasında ve tam ekran uyarı / teklif zili çalarken (sessiz) başlamaz. */
    async function calSiradaki() {
      if (dongu) return;
      dongu = true;
      try {
        while (acik && !kayitta && sira.length && (!sustur || sira[0] === elle)) {
          const id = sira.shift();
          if (id === elle) elle = null;
          const m = mesajlar.find((x) => x.id === id);
          if (!m) continue;
          calan = id;
          degisti();
          let s = 'calinamadi';
          try {
            const v = await indir(id);
            if (calan !== id) s = 'durdu';
            else if (!v) s = 'yok';
            else s = (await cal({ id, tur: v.tur, bayt: v.bayt, ad: m.ad })) || 'calinamadi';
          } catch (e) {
            s = e && e.cevrimdisi ? 'cevrimdisi' : 'calinamadi';
          }
          if (calan === id) calan = null;
          m.sonuc = s;
          if (s === 'bitti') m.dinlendi = true;
          if (s === 'yok') { mesajlar = mesajlar.filter((x) => x.id !== id); onbellek.delete(id); } // 2 saati doldu
          degisti();
        }
      } finally {
        dongu = false;
      }
    }
    /** Listeden / şeritten elle dinleme: çalanı keser, bu sesi öne alır */
    function dinle(id) {
      id = Number(id);
      if (!acik || kayitta || !mesajlar.some((m) => m.id === id)) return false;
      sira = [id, ...sira.filter((x) => x !== id)];
      elle = id; // elle dinleme, uyarı ekranı açıkken (sessiz) de çalışır
      kes();
      calSiradaki();
      return true;
    }
    /** Mikrofon açılmadan hemen önce: çalan ses kesilir ve kayıt bitince baştan çalınmak üzere sıranın başına döner */
    function kayitBasladi() {
      kayitta = true;
      if (calan != null) { sira = [calan, ...sira.filter((x) => x !== calan)]; kes(); degisti(); }
    }
    function kayitBitti() { kayitta = false; calSiradaki(); }
    function kendiligindenAyarla(v) {
      kendiliginden = Boolean(v);
      if (!kendiliginden) { sira = []; kes(); }
      degisti();
    }
    /** Kayıt bitti → gönder. kayit: { bayt (Uint8Array), tur, sure_ms }. Döner: { ok, sonuc, metin, tekrar } */
    async function gonder(kayit) {
      const tur = sesTur(kayit && kayit.tur);
      const bayt = kayit && kayit.bayt;
      const son = (sonuc) => { sonGonderim = { ok: false, sonuc, metin: SES_SONUC[sonuc] || SES_SONUC.hata, tekrar: false }; degisti(); return sonGonderim; };
      if (!acik) return son('vardiya_kapali');
      if (!tur) return son('tur_gecersiz');
      if (!bayt || !bayt.length) return son('veri_gecersiz');
      if (bayt.length > ayar.enBuyukBayt) return son('cok_buyuk');
      if (!(Number(kayit.sure_ms) >= ayar.enKisaMs)) return son('cok_kisa');
      bekleyen = { p_veri_base64: b64Yaz(bayt), p_tur: tur, p_sure_ms: Math.min(ayar.enUzunMs, Math.round(Number(kayit.sure_ms))) };
      return tekrarDene();
    }
    /** "Gönderilemedi — tekrar dene": kayıt bellekte durur (uygulama kapanırsa kaybolur) */
    async function tekrarDene() {
      if (!bekleyen) return { ok: false, sonuc: 'yok', metin: '', tekrar: false };
      if (gonderiyor) return { ok: false, sonuc: 'bekle', metin: '', tekrar: true };
      gonderiyor = true;
      sonGonderim = null;
      degisti();
      let s = 'hata';
      try {
        const r = await rpc('defter_ses_gonder', bekleyen);
        s = (r && r.sonuc) || 'hata';
      } catch (e) {
        s = e && e.cevrimdisi ? 'cevrimdisi' : 'hata';
      }
      gonderiyor = false;
      if (!['cevrimdisi', 'hata', 'cok_sik'].includes(s)) bekleyen = null; // gitti ya da yeniden denemek işe yaramaz
      if (s === 'tamam') sonYoklama = 0; // kendi mesajım listeye hemen düşsün
      sonGonderim = { ok: s === 'tamam', sonuc: s, metin: SES_SONUC[s] || SES_SONUC.hata, tekrar: Boolean(bekleyen) };
      degisti();
      return sonGonderim;
    }
    function vazgec() { bekleyen = null; sonGonderim = null; degisti(); }
    /** Ekran için tek özet */
    function gorunum() {
      const c = calan != null ? mesajlar.find((m) => m.id === calan) : null;
      const bekleyenler = mesajlar.filter((m) => m.taze && !m.dinlendi && m.id !== calan);
      let serit = null;
      if (c) serit = { kod: 'caliyor', id: c.id, ad: c.ad, metin: `${c.ad} konuşuyor` };
      else if (bekleyenler.length && !sira.length) {
        const m = bekleyenler[0];
        serit = { kod: 'bekliyor', id: m.id, ad: m.ad, adet: bekleyenler.length, metin: bekleyenler.length > 1 ? `${bekleyenler.length} yeni ses — dinlemek için dokun` : `${m.ad} konuştu — dinlemek için dokun` };
      }
      return { acik, kayitta, gonderiyor, kendiliginden, tekrar: Boolean(bekleyen), sonGonderim, calan, serit, dinlenmemis: bekleyenler.length,
        mesajlar: mesajlar.slice().reverse().map((m) => ({ ...m })) };
    }
    return {
      yokla, dinle, gonder, tekrarDene, vazgec, kayitBasladi, kayitBitti, kendiligindenAyarla, gorunum,
      sifirla: () => { acik = false; kapat(); kayitta = false; sustur = false; kendiliginden = true; yokZamani = 0; },
    };
  }

  return {
    yetenekVar, SES_AYAR, SES_SONUC, sesBicimSec, sesTur, sesBirak, sesSayac, sesSaniye, sesAd, sesYoneticisi, b64Yaz, b64Oku,
    KONUM_RIZA_METNI, KONUM_ARALIK_SN, konumRizaSorulsun, konumGonderilsin, teslimKonumuAlinsin, konumYoneticisi,
    iosSurumu, webBildirimDurumu, hashSiparis, teklifSesiCalsin, TEKLIF_SES_MS,
    api, kuyruk, islemAdi, cikisBekleyen, rastgele, eylemKimligi, kayitAdi, dugmeler, uyarilar, almaYazisi, odemeAdi, para, kodDuzelt, CevrimdisiHata, SunucuHata,
    durumAdi, tahminiDurum, nedenDogrula, iptalUyarisi, adimYazisi, DURUM_ADI, ekranUyarilari, ekranUyarisi, gordumCagrisi,
    gosterilen, fcmAnahtari, sorguAraligi, siparisNo, bildirimYoluYazisi, varisAyari, varisDurumu, paraKutusu, GOREV_ADIM, KAYNAK_ADI, alamazNedeni, GOSTERILEN_SURE_MS, GOSTERILEN_EN_FAZLA, SORGU_ARALIK_MS,
    kartliMi, posEsigi, poslar, posSeridi, posSorusu, teklifPosUyarisi, posIadeArgs, POS_ESIK_VARSAYILAN,
    teklifSayaci, saatFarki, bitirDurumu, isletmeNotu, sonrakiHatirlatma, teklifGizli,
    yeEki, nakitMi, nakitBorclar, nakitToplam, nakitSeridi, nakitVerilebilir, nakitSorusu, nakitSoruKaydi, nakitTeslimIsaretle, aramaBilgisi,
  };
});
