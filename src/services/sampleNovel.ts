import type { ParsedBookResult } from '../types';

export function createSampleNovel(): ParsedBookResult {
  const now = Date.now();
  const chapters = [
    {
      index: 0,
      title: 'Bölüm 1: Sisli İskeledeki Fener',
      content: [
        '<p>Limanın taş rıhtımı gece yarısından sonra neredeyse tamamen sessizliğe bürünmüştü. Rüzgar, demirli teknelerin halatlarını usulca gıcırdatıyor; uzaktaki deniz feneri sisin içinden soluk bir kehribar halkası çiziyordu.</p>',
        '<p>Kael, paltosunun yakasını kaldırıp elindeki eski pirinç pusulaya baktı. İbre kuzeyi değil, denizin ortasındaki görünmez bir noktayı işaret ediyordu. Üç yıldır aradığı haritanın son parçası bu koyda olmalıydı.</p>',
        '<p>Tahta iskelenin ucunda bekleyen yaşlı kayıkçı başını kaldırdı. "Bu saatte açık denize çıkanlar ya çok cesurdur ya da kaybedecek bir şeyi kalmamıştır," dedi kısık bir sesle. Kael gülümsemedi; yalnızca gümüş sikkeyi uzatıp tekneye adımını attı.</p>'
      ].join('\n')
    },
    {
      index: 1,
      title: 'Bölüm 2: Batık Kütüphane',
      content: [
        '<p>Suyun altındaki kemerler, ay ışığının kırıldığı derinlikte solgun bir mermer şehir gibi parlıyordu. Kayıkçı kürekleri durdurduğunda etrafta tek bir dalga sesi bile kalmamıştı.</p>',
        '<p>Kael su geçirmez deri çantasını omzuna sabitledi ve basamakların başladığı sığlığa doğru indi. Taş duvarlara oyulmuş yazıtlar hâlâ okunabiliyordu; kadim bilginlerin mürekkebi tuzlu suya direnmişti.</p>',
        '<p>İkinci salonun ortasında, cam bir fanusun içinde duran siyah ciltli defter tüm odayı hafifçe aydınlatıyordu. Yaprakları açtığında, ilk sayfadaki mühür kendi soyadını taşıyordu.</p>'
      ].join('\n')
    },
    {
      index: 2,
      title: 'Bölüm 3: Yıldızların Altındaki Yemin',
      content: [
        '<p>Kıyıya döndüklerinde doğu ufku soluk bir menekşe rengine bürünmeye başlamıştı. Kael, defterin satırları arasında gizlenmiş koordinatları zihnine kazırken rüzgarın yön değiştirdiğini hissetti.</p>',
        '<p>Şafak sökerken arkasına dönüp denize son kez baktı. Artık nereye gideceğini biliyordu; kuzeydeki demir geçit, tüm soruların cevabını saklıyordu.</p>'
      ].join('\n')
    },
    {
      index: 3,
      title: 'Bölüm 4: Demir Geçit',
      content: [
        '<p>Dağların arasındaki dar vadi, öğle güneşi altında bile serin ve gölgeliydi. Kael atını taş köprünün başında durdurdu ve haritadaki son işareti kontrol etti.</p>',
        '<p>Yamaçtaki eski gözcü kulesinin kapısı aralıktı. İçerideki ocakta yeni sönmüş küller vardı; demek ki buraya ondan önce ulaşan birileri daha olmuştu.</p>'
      ].join('\n')
    },
    {
      index: 4,
      title: 'Bölüm 5: Gölge Muhafızları',
      content: [
        '<p>Kulenin üst katındaki pencereden vadiye baktığında, aşağıdaki patikada ilerleyen üç süvariyi fark etti. Pelerinlerinin omzundaki gümüş kurt arması, onları hemen ele veriyordu.</p>',
        '<p>Kael defteri ceketinin iç cebine yerleştirdi ve gizli taş merdivenlerden aşağı inmeye başladı. Yolculuğun asıl sınavı şimdi başlıyordu.</p>'
      ].join('\n')
    }
  ];

  return {
    book: {
      id: `book_${now}_sample`,
      title: 'Kuzey Denizinin Feneri',
      author: 'Örnek Novel',
      format: 'txt',
      cover: null,
      coverImageId: null,
      rating: 0,
      notes: '',
      totalChapters: chapters.length,
      currentChapterIndex: 0,
      scrollProgress: 0,
      readChapters: [],
      lastReadTime: now,
      addedAt: now,
      lastActivityAt: now,
      createdAt: now
    },
    chapters
  };
}
