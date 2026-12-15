# Chart Pattern AI — İlk çalışan sürüm

## Mimari
- GitHub Pages: arayüz (index.html)
- Cloudflare Worker: API (worker.js)
- Piyasa verisi: Bybit V5 USDT Linear Perpetual (Cloudflare Worker üzerinden)
- Görsel analiz: Google Gemini API (GEMINI_API_KEY Worker secret)

## İlk sürüm özellikleri
- Bybit USDT Linear Perpetual piyasasında 24 saatlik hacme göre ilk 100 sözleşmenin taranması
- 15 dakikalık kapanmış mumlarda UT Bot + Godmode bölge kırılımı teyidi; teyitsiz kayıtlar TAKİP olarak gösterilir
- Arayüz açıkken 60 saniyede otomatik tarama
- Üç zaman dilimi ekran görüntüsünü Gemini ile analiz etme
- LONG / SHORT / TAKİP sınıflandırması ve işlem planı alanları
- Otomatik emir gönderimi yoktur

## Cloudflare Worker kurulumu
1. Cloudflare Dashboard → Workers & Pages → chart-pattern-ai-api.
2. Worker kodunu worker.js dosyasındaki içerikle değiştir ve Deploy et.
3. Settings → Variables and Secrets bölümünde GEMINI_API_KEY adlı secret tanımla.
4. Worker URL'sinde /health ve /scanner uç noktalarını kontrol et.

## Otomatik Telegram taraması
- Worker tarafındaki `scheduled` handler, en yüksek hacimli 100 USDT perpetual sözleşmeyi tarar.
- Yalnızca doğrulanmış LONG/SHORT sinyalleri Telegram'a gönderilir; TAKİP kayıtları bildirim oluşturmaz.
- Tekrarlı bildirimleri engellemek için `SIGNAL_DEDUPE` adlı Workers KV binding gerekir.
- Zamanlanmış taramanın çalışması için Cloudflare Worker ayarlarında Cron Trigger tanımlanmalıdır. Kodda scheduled handler bulunması tek başına Cron Trigger oluşturmaz.
- Gerekli Worker secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`; görsel analiz için ayrıca `GEMINI_API_KEY`.

## API uç noktaları
- GET /health
- GET /scanner
- GET /klines?symbol=BTCUSDT&interval=15m
- POST /analyze

## Güvenlik ve sınırlar
- API anahtarını tarayıcıya veya GitHub deposuna koyma; yalnızca Cloudflare Secret olarak sakla.
- Piyasa verisi Cloudflare Worker tarafından Bybit V5 API üzerinden alınır; emir gönderilmez.
- İlk sürüm Cloudflare ücretsiz Worker alt istek sınırına uygun olması için 100 sözleşmeyle sınırlıdır.
- Teknik sinyaller olasılık senaryosudur; finansal tavsiye veya kazanç garantisi değildir.
