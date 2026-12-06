# Chart Pattern AI — İlk çalışan sürüm

## Mimari
- GitHub Pages: arayüz (index.html)
- Cloudflare Worker: API (worker.js)
- Piyasa verisi: Binance USD-M Futures
- Görsel analiz: Google Gemini API (GEMINI_API_KEY Worker secret)

## İlk sürüm özellikleri
- En yüksek hacimli 15 USDT sürekli vadeli sözleşmede tarama
- 4H / 1H / 15M EMA, RSI, hacim ve yakın destek/direnç kırılım puanlaması
- Arayüz açıkken 60 saniyede otomatik tarama
- Üç zaman dilimi ekran görüntüsünü Gemini ile analiz etme
- LONG / SHORT / TAKİP sınıflandırması ve işlem planı alanları
- Otomatik emir gönderimi yoktur

## Cloudflare Worker kurulumu
1. Cloudflare Dashboard → Workers & Pages → chart-pattern-ai-api.
2. Worker kodunu worker.js dosyasındaki içerikle değiştir ve Deploy et.
3. Settings → Variables and Secrets bölümünde GEMINI_API_KEY adlı secret tanımla.
4. Worker URL'sinde /health ve /scanner uç noktalarını kontrol et.

## API uç noktaları
- GET /health
- GET /scanner
- GET /klines?symbol=BTCUSDT&interval=15m
- POST /analyze

## Güvenlik ve sınırlar
- API anahtarını tarayıcıya veya GitHub deposuna koyma; yalnızca Cloudflare Secret olarak sakla.
- Tarayıcı Binance Futures piyasa verisini okur, emir göndermez.
- İlk sürüm Cloudflare ücretsiz Worker alt istek sınırına uygun olması için 15 sözleşmeyle sınırlıdır.
- Teknik sinyaller olasılık senaryosudur; finansal tavsiye veya kazanç garantisi değildir.
