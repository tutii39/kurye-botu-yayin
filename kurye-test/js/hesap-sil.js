// JetTakip Kurye — "Hesabımı sil" mantığı (15.12; docs/plan/MAGAZA-HAZIRLIK.md e). Arayüzden bağımsız: tarayıcıda
// window.JTHesapSil, Node testlerinde require. cekirdek.js'e YAZILMADI: o dosyanın paneldeki birebir kopyası
// (remote/panel/kanal/cekirdek.js) donuk; hesap silme yalnız kurye uygulamasında var.
(function (kok, fabrika) {
  const m = fabrika(typeof module === 'object' && module.exports ? require('./cekirdek.js') : kok.JTC);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else kok.JTHesapSil = m;
})(typeof self !== 'undefined' ? self : this, function (C) {
  const { yetenekVar, eylemKimligi } = C;

  // ------------------------------------------------------------------ hesap silme (15.12; docs/plan/MAGAZA-HAZIRLIK.md e)
  // "Hesabımı sil" YALNIZ merkez "hesap_sil" yeteneğini bildirirse (taslak SQL 20261215090000_hesap_sil.sql) ve kurye
  // rolünde görünür. Yetenek yokken (bugünkü canlı merkez) düğme yok, defter_hesap_sil* fonksiyonlarına HİÇ istek gitmez.
  // Karar: engel yoksa anında silinir; engel varsa talep kaydı açılır (yönetici engel kalkınca tamamlar).
  // İnternet yoksa silme başlamaz ve kuyruğa GİRMEZ (kurye görmeden sonradan kendiliğinden silinmesin).
  const HESAP_SIL_METNI = {
    baslik: 'Hesabımı sil',
    giris: 'Hesabını silersen bu uygulamaya bir daha giremezsin. Bu işlem geri alınamaz.',
    silinenBaslik: 'Silinecekler',
    silinen: ['Adın ve telefon numaran', 'Bu telefonun kaydı ve bildirim adresi', 'Konum iznin, son konumun ve yol kaydın', 'Sesli mesajların', 'Giriş kodların'],
    kalanBaslik: 'Adın olmadan saklanacaklar',
    kalan: ['Teslim ettiğin siparişlerin kaydı', 'Nakit ve POS kayıtları', 'Kartlı siparişlerin fiş fotoğrafı (süresi dolunca kendiliğinden silinir)',
      'İtiraz edilen bir siparişin yol kaydı (itiraz kapanana kadar)'],
    engelBaslik: 'Şu an silinemiyor',
    engelAlt: 'Bunları kapatınca buradan kendin silebilirsin. İstersen şimdi talep bırak: yöneticin görür, engel kalkınca o tamamlar.',
    talepVar: 'Silme talebin yöneticinde bekliyor.',
    onay: 'HESABIMI SİL',
    onayTalep: 'SİLME TALEBİ BIRAK',
    tut: '3 saniye basılı tut',
    silindiBaslik: 'Hesabın silindi',
    silindiMetin: 'Adın, numaran ve bu telefonun kaydı silindi. Bu telefondan çıkış yapıldı.',
    talepBaslik: 'Talebin alındı',
    talepMetin: 'Hesabın henüz silinmedi. Aşağıdakiler kapanınca yöneticin silmeyi tamamlar ya da sen buradan yeniden silebilirsin. O zamana kadar çalışmaya devam edebilirsin.',
  };
  const HESAP_SIL_ENGEL = {
    vardiya: ['Vardiyan açık', 'Önce vardiyanı bitir.'],
    paket: ['Elinde paket var', 'Önce elindeki paketi teslim et.'],
    nakit: ['İşletmeyle nakit hesabın açık', 'Önce parayı işletmeye ver; işletme onaylayınca hesap kapanır. Sorun varsa yöneticini ara.'],
    pos: ['POS cihazı sende', 'Önce POS cihazını işletmeye geri ver.'],
  };
  const HESAP_SIL_TUT_MS = 3000;
  /** Merkezin engel kodları → ekranda gösterilecek [başlık, ne yapmalı] çiftleri (tanınmayan kod: genel cümle) */
  function hesapSilEngelleri(kodlar) {
    return (Array.isArray(kodlar) ? kodlar : []).map((k) => HESAP_SIL_ENGEL[k] || ['Hesabında kapanmamış bir iş var', 'Yöneticini ara.']);
  }
  /** Düğme görünsün mü? Yalnız kurye rolünde ve merkez yeteneği bildiriyorsa. */
  function hesapSilGorunur(ozet, rol) {
    return rol === 'kurye' && yetenekVar(ozet, 'hesap_sil');
  }
  /**
   * rpc(fn, args): cihaz anahtarını kendisi ekler. Yetenek bayrağı her çağrıda verilir; yoksa İSTEK ATILMAZ.
   * durumOku → { ok, silinebilir, engel, talep } | { ok: false, hata: 'yok' | 'cevrimdisi' | 'cihaz' | 'hata' }
   * sil      → { ok, sonuc: 'silindi' | 'talep', engel } | { ok: false, hata: ... }. İnternet koparsa aynı eylem kimliği
   *            saklanır: yeniden basılınca merkez ilk sonucu döndürür (iki kez işlenmez).
   */
  function hesapSilYoneticisi({ rpc, eylemUret = eylemKimligi }) {
    let eylem = null, mesgul = false;
    const hata = (e) => ({ ok: false, hata: e && e.cevrimdisi ? 'cevrimdisi' : /cihaz tanimli degil/.test((e && e.message) || '') ? 'cihaz' : 'hata' });
    async function durumOku({ yetenek = false } = {}) {
      if (!yetenek) return { ok: false, hata: 'yok' };
      try {
        const d = await rpc('defter_hesap_sil_durum', {});
        const engel = Array.isArray(d && d.engel) ? d.engel : [];
        return { ok: true, silinebilir: Boolean(d && d.silinebilir) && engel.length === 0, engel, talep: (d && d.talep) || null };
      } catch (e) { return hata(e); }
    }
    async function sil({ yetenek = false } = {}) {
      if (!yetenek) return { ok: false, hata: 'yok' };
      if (mesgul) return { ok: false, hata: 'mesgul' };
      mesgul = true;
      eylem = eylem || eylemUret();
      try {
        const r = await rpc('defter_hesap_sil', { p_eylem: eylem });
        eylem = null;
        if (r && r.sonuc === 'silindi') return { ok: true, sonuc: 'silindi', engel: [] };
        if (r && r.sonuc === 'talep') return { ok: true, sonuc: 'talep', engel: Array.isArray(r.engel) ? r.engel : [] };
        return { ok: false, hata: 'hata' };
      } catch (e) {
        const h = hata(e);
        if (h.hata !== 'cevrimdisi') eylem = null; // cevap alınamadıysa aynı kimlikle yeniden denenir
        return h;
      } finally { mesgul = false; }
    }
    return { durumOku, sil, bekleyenEylem: () => eylem, sifirla: () => { eylem = null; mesgul = false; } };
  }

  return { HESAP_SIL_METNI, HESAP_SIL_TUT_MS, hesapSilEngelleri, hesapSilGorunur, hesapSilYoneticisi };
});
