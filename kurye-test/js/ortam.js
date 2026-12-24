// JetTakip Kurye — ortam kararı: web / Android uygulaması / iPhone uygulaması (15.12; docs/plan/IPHONE-GERCEK-UYGULAMA.md).
// Arayüzden bağımsız: tarayıcıda window.JTOrtam, Node testlerinde require. cekirdek.js'e YAZILMADI: o dosyanın paneldeki
// birebir kopyası (remote/panel/kanal/cekirdek.js) donuk.
(function (kok, fabrika) {
  const m = fabrika();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else kok.JTOrtam = m;
})(typeof self !== 'undefined' ? self : this, function () {
  // ------------------------------------------------------------------ ortam: web / Android uygulaması / iPhone uygulaması (15.12)
  // Üçüncü durum (docs/plan/IPHONE-GERCEK-UYGULAMA.md): aynı www kodu Capacitor ile iPhone'da sarmalanınca "eklenti var + iPhone".
  // Web bildirimi kapalı (bildirimi uygulamanın kendisi alacak), Android'e özgü adımlar yok; hazırlık: bildirim + konum + mikrofon.
  /** window.Capacitor → 'web' | 'android' | 'ios'. Platform adı okunamazsa yerel uygulama Android sayılır (bugünkü davranış). */
  function ortamTuru(cap) {
    try {
      if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return 'web';
      return typeof cap.getPlatform === 'function' && cap.getPlatform() === 'ios' ? 'ios' : 'android';
    } catch (e) { return 'web'; }
  }
  const iosUygulamasi = (cap) => ortamTuru(cap) === 'ios';
  /** iPhone uygulamasının hazırlık adımları (yalnız üç izin). d: eklentinin durum() cevabı; bilinmeyen izin "henüz ölçülmedi" (null). */
  function iosHazirlikAdimlari(d) {
    const h = (d && d.hazirlik) || {};
    const durum = (v) => (v === true ? true : v === false ? false : null);
    const adim = (id, baslik, v, aciklama, yontem) => ({ id, baslik, durum: durum(v), aciklama, dugmeler: v === true ? [] : [['İzin ver', yontem]] });
    return [
      adim('bildirim', 'Bildirim izni', h.bildirim_izni, 'Sipariş geldiğinde telefonun çalması için gerekli. Açılan soruda <b>İzin Ver</b> deyin.', 'bildirimIzniIste'),
      adim('konum', 'Konum izni', h.konum_izni, 'Açılan soruda <b>"Uygulamayı Kullanırken İzin Ver"</b> deyin. Konum yalnız vardiyadayken ve uygulama açıkken alınır; paylaşmak istemezseniz çalışmaya aynen devam edersiniz.', 'konumIzniIste'),
      adim('mikrofon', 'Mikrofon izni', h.mikrofon_izni, 'Sesli mesaj için. Mikrofon yalnız konuşma düğmesine basılı tutarken açılır.', 'mikrofonIzniIste'),
    ];
  }

  return { ortamTuru, iosUygulamasi, iosHazirlikAdimlari };
});
