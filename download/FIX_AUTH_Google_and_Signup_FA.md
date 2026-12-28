# رفع خطاهای ثبت‌نام و ورود با گوگل — MarketPlus

تاریخ: 2026-12-28 | پروژه Supabase: `awkcnbqpfgelgadevgcn` | آدرس سایت: `https://app.marketplus.workers.dev`

## نتیجه راستی‌آزمایی (با تست واقعی روی سرور)

| مورد | نتیجه تست | تشخیص |
|---|---|---|
| ثبت‌نام با ایمیل | ✅ کاربر آزمایشی با موفقیت ساخته شد | سرویس ثبت‌نام سالم است؛ خطای شما مربوط به محدودیت ارسال ایمیل تایید بوده است |
| ایمیل تایید (درخواست تکراری) | ❌ خطای `over_email_send_rate_limit` | «هر ۴۷ ثانیه یک‌بار می‌توانید درخواست دهید» — پیام خام انگلیسی نمایش داده می‌شد |
| ورود با گوگل | ❌ خطای `Unsupported provider: provider is not enabled` | **Provider گوگل در پروژه Supabase فعال نشده است** — باید از داشبورد فعال شود |

کد فرانت‌اند اصلاح شد: پیام‌های خطای مربوط به محدودیت ایمیل و ثبت‌نام غیرفعال حالا پیام واضح و دوستانه نشان می‌دهند، و پیام موفقیت ثبت‌نام ایمیل کاربر و یادآوری پوشه Spam را هم ذکر می‌کند.

---

## بخش ۱ — فعال‌کردن ورود با گوگل (علت اصلی خطای گوگل)

### گام ۱: ساخت OAuth Client در Google Cloud

1. به https://console.cloud.google.com بروید و با اکانت گوگل خود وارد شوید.
2. از بالای صفحه پروژه‌ای بسازید یا انتخاب کنید (مثلاً `MarketPlus`).
3. منوی **APIs & Services → OAuth consent screen**:
   - User Type را **External** انتخاب کنید و Create بزنید.
   - App name: `MarketPlus` ، ایمیل پشتیبانی و ایمیل توسعه‌دهنده را خودتان بگذارید.
   - در **Scopes** همان پیش‌فرض‌ها (`openid`, `email`, `profile`) کافی است.
   - در **Test users** ایمیل خود را اضافه کنید (در حالت Testing فقط این‌ها می‌توانند وارد شوند؛ برای عمومی شدن، وضعیت اپ را Publish کنید).
   - Save کنید.
4. منوی **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - **Authorized JavaScript origins**:
     - `https://app.marketplus.workers.dev`
     - `http://localhost:3000` (برای توسعه محلی)
   - **Authorized redirect URIs** (مهم‌ترین فیلد — دقیقاً این):
     ```
     https://awkcnbqpfgelgadevgcn.supabase.co/auth/v1/callback
     ```
5. Create بزنید و دو مقدار را کپی کنید:
   - `Client ID` (شبیه `xxxx.apps.googleusercontent.com`)
   - `Client Secret`

### گام ۲: فعال‌سازی Provider در Supabase

1. به https://supabase.com/dashboard بروید و پروژه `awkcnbqpfgelgadevgcn` را باز کنید.
2. منوی **Authentication → Sign In / Up** (در پروژه‌های جدید: تب **Providers**).
3. روی **Google** کلیک کنید و سوییچ **Enable Google provider** را روشن کنید.
4. `Client ID` و `Client Secret` گوگل را در دو فیلد مربوطه Paste کنید و **Save** بزنید.

### گام ۳: تنظیم Redirect URLs در Supabase

در همان بخش **Authentication → URL Configuration**:

- **Site URL** باید باشد:
  ```
  https://app.marketplus.workers.dev
  ```
  (اگر روی `localhost` مانده باشد، لینک تایید ایمیل و بازگشت گوگل به اشتباه به لوکال می‌رود.)
- **Redirect URLs** این موارد را داشته باشد:
  ```
  https://app.marketplus.workers.dev/**
  http://localhost:3000/**
  ```

### گام ۴: تست

به `https://app.marketplus.workers.dev/login` بروید و «Continue with Google» را بزنید. باید پنجره انتخاب اکانت گوگل باز شود و پس از تایید، به داشبورد برگردید و وارد شده باشید.

---

## بخش ۲ — رفع مشکلات ثبت‌نام با ایمیل

ثبت‌نام از نظر API سالم است؛ مشکل از ایمیل تایید است. یکی از دو گزینه زیر را انتخاب کنید:

### گزینه A — سریع‌ترین راه: برداشتن الزام تایید ایمیل (پیشنهادی برای شروع)

1. داشبورد Supabase → **Authentication → Sign In / Up**.
2. تیک **Confirm email** را بردارید و Save کنید.
3. از این پس ثبت‌نام بلافاصله وارد می‌شود و هیچ ایمیلی لازم نیست.

> نکته امنیتی: با RLS که روی جدول‌ها فعال است، برداشتن تایید ایمیل ریسک چندانی ندارد؛ فقط ممکن است ایمیل‌های جعلی ثبت شوند که چون API شما با service key کار می‌کند و اعتبارسنجی سمت سرور دارید، مشکلی ایجاد نمی‌کند.

### گزینه B — حفظ تایید ایمیل با SMTP اختصاصی (اگر تایید ایمیل را می‌خواهید)

سرویس ایمیل پیش‌فرض Supabase (Built-in) سهمیه ارسال بسیار محدودی دارد و برای استفاده واقعی توصیه نمی‌شود:

1. یک اکانت در https://resend.com بسازید (رایگان: ۳۰۰۰ ایمیل در ماه) و یک API Key بگیرید؛ یا از SMTP جیمیل خود استفاده کنید.
2. داشبورد Supabase → **Project Settings → Authentication → SMTP Settings**:
   - Enable Custom SMTP را روشن کنید.
   - Sender email و Sender name را بگذارید.
   - Host: `smtp.resend.com` ، Port: `465` ، Username: `resend` ، Password: همان API Key.
3. **Save** کنید. از این پس ایمیل‌های تایید واقعی و سریع ارسال می‌شوند.

### محدودیت‌های نرمال که باید بدانید

- حتی با SMTP سالم، سوپابیس بین درخواست‌های پشت‌سرهم فاصله حدود ۶۰ ثانیه‌ای اعمال می‌کند؛ اگر چند‌بار پشت‌سرهم ثبت‌نام زنید پیام «wait a minute» می‌گیرید — طبیعی است.
- ایمیل‌های Built-in ممکن است به پوشه Spam بروند یا با تأخیر چنددقیقه‌ای برسند.

---

## چک‌لیست نهایی

- [ ] Google provider در Supabase فعال و Client ID/Secret ذخیره شده
- [ ] Redirect URI گوگل دقیقاً `https://awkcnbqpfgelgadevgcn.supabase.co/auth/v1/callback` است
- [ ] Site URL روی `https://app.marketplus.workers.dev` است
- [ ] Confirm email برداشته شده یا SMTP اختصاصی تنظیم شده
- [ ] تست ثبت‌نام با ایمیل واقعی موفق
- [ ] تست «Continue with Google» موفق
