// MarketPlus — Final Implementation Report (Persian / RTL)
// Cover: Recipe R1 (Pure Paragraph, mirrored RTL) per docx skill design-system.
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  Header, Footer, PageNumber, NumberFormat, AlignmentType, HeadingLevel,
  WidthType, BorderStyle, ShadingType, TableLayoutType, SectionType,
  TableOfContents,
} = require("docx");
const fs = require("fs");

// ---------- Palette (Cool + Heavy + Calm → deep navy, finance) ----------
const P = {
  primary: "0B1F33",   // headings
  body: "1A2430",      // body text
  secondary: "5B6B7D", // captions
  accent: "2F7FC1",    // accent lines
  surface: "EEF3F9",   // table header fill
  cover: {
    bg: "0E1A2B",
    titleColor: "FFFFFF",
    subtitleColor: "B9C8DA",
    metaColor: "D9E4F0",
    footerColor: "8FA3B8",
    accent: "3E97D8",
  },
};

const FA_FONT = { ascii: "Tahoma", hAnsi: "Tahoma", cs: "Tahoma" };
const EN_FONT = { ascii: "Calibri", hAnsi: "Calibri", cs: "Calibri" };
const CODE_FONT = { ascii: "Consolas", hAnsi: "Consolas", cs: "Consolas" };

// ---------- Run helpers ----------
function fa(text, o = {}) {
  const { bold, italic } = o;
  return new TextRun({
    text, rightToLeft: true, sizeComplexScript: true,
    boldComplexScript: bold ? true : undefined,
    font: FA_FONT, size: o.size || 24, color: o.color || P.body,
    bold, italics: italic,
  });
}
function en(text, o = {}) {
  return new TextRun({
    text, font: o.code ? CODE_FONT : (o.font || EN_FONT),
    size: o.size || 22, color: o.color || P.body, bold: o.bold,
  });
}
// Split a mixed Persian/Latin string into dedicated runs — avoids
// mid-run font-fallback artifacts in large bidi titles.
function mixedRuns(text, o = {}) {
  const parts = text.split(/([A-Za-z][A-Za-z0-9+._\-/]*)/g).filter(s => s !== "");
  return parts.map(p => /^[A-Za-z]/.test(p)
    ? en(p, { ...o, font: o.latinFont || { ascii: "Georgia", hAnsi: "Georgia", cs: "Georgia" } })
    : fa(p, o));
}

// ---------- Paragraph helpers ----------
function bodyP(runs, o = {}) {
  return new Paragraph({
    bidirectional: true,
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: 312, after: o.after ?? 140 },
    children: runs,
  });
}
function body(text, o = {}) { return bodyP([fa(text, o)], o); }

function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    bidirectional: true,
    alignment: AlignmentType.START,
    spacing: { before: 360, after: 160, line: 312 },
    children: [fa(text, { bold: true, size: 32, color: P.primary })],
  });
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    bidirectional: true,
    alignment: AlignmentType.START,
    spacing: { before: 260, after: 120, line: 312 },
    children: [fa(text, { bold: true, size: 28, color: P.primary })],
  });
}
function caption(text) {
  return new Paragraph({
    bidirectional: true, keepNext: true,
    alignment: AlignmentType.START,
    spacing: { before: 160, after: 80, line: 312 },
    children: [fa(text, { bold: true, size: 21, color: P.secondary })],
  });
}

// ---------- RTL table helper ----------
const cellMargins = { top: 60, bottom: 60, left: 120, right: 120 };
const tableBorders = {
  top: { style: BorderStyle.SINGLE, size: 2, color: "9AA6B2" },
  bottom: { style: BorderStyle.SINGLE, size: 2, color: "9AA6B2" },
  left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
  insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: "D8E0EA" },
  insideVertical: { style: BorderStyle.NONE },
};
function tCell(content, { header = false, width = 25, code = false } = {}) {
  const runs = Array.isArray(content)
    ? content
    : [header ? fa(content, { bold: true, size: 21, color: P.primary })
              : (code ? en(content, { size: 20 }) : fa(content, { size: 21 }))];
  return new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    margins: cellMargins,
    shading: header ? { type: ShadingType.CLEAR, fill: P.surface } : undefined,
    children: [new Paragraph({
      bidirectional: true, alignment: AlignmentType.START,
      spacing: { line: 276 }, children: runs,
    })],
  });
}
function rtlTable(headers, rows, widths, codeCols = []) {
  return new Table({
    visuallyRightToLeft: true,
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: tableBorders,
    rows: [
      new TableRow({
        tableHeader: true, cantSplit: true,
        children: headers.map((t, i) => tCell(t, { header: true, width: widths[i] })),
      }),
      ...rows.map(r => new TableRow({
        cantSplit: true,
        children: r.map((t, i) => tCell(t, { width: widths[i], code: codeCols.includes(i) })),
      })),
    ],
  });
}

// ---------- Cover title layout (Persian-aware width, per design-system) ----------
function splitTitleLines(title, charsPerLine) {
  if (title.length <= charsPerLine) return [title];
  const breakAfter = new Set([..."،؛:!؟", ..."-_—–·/", ..." \t"]);
  const lines = [];
  let remaining = title;
  while (remaining.length > charsPerLine) {
    let breakAt = -1;
    for (let i = charsPerLine; i >= Math.floor(charsPerLine * 0.6); i--) {
      if (i < remaining.length && breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
    }
    if (breakAt === -1) {
      const limit = Math.min(remaining.length, Math.ceil(charsPerLine * 1.3));
      for (let i = charsPerLine + 1; i < limit; i++) {
        if (breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
      }
    }
    if (breakAt === -1) {
      breakAt = charsPerLine;
      // Never split a word (Latin or Persian): walk back to the nearest space.
      const isWordChar = (ch) => ch && /[\p{L}\p{N}\u200c]/u.test(ch);
      if (isWordChar(remaining[breakAt - 1]) && remaining[breakAt] && isWordChar(remaining[breakAt])) {
        for (let i = breakAt; i >= Math.floor(charsPerLine * 0.5); i--) {
          if (remaining[i - 1] === " ") { breakAt = i; break; }
        }
      }
    }
    lines.push(remaining.slice(0, breakAt).trim());
    remaining = remaining.slice(breakAt).trim();
  }
  if (remaining) lines.push(remaining);
  if (lines.length > 1 && lines[lines.length - 1].length <= 2) {
    const last = lines.pop();
    lines[lines.length - 1] += " " + last;
  }
  return lines;
}
function calcTitleLayout(title, maxWidthTwips, preferredPt = 40, minPt = 24) {
  const charWidth = (pt) => pt * 12; // Persian/Arabic avg glyph width ≈ 0.55em
  const charsPerLine = (pt) => Math.floor(maxWidthTwips / charWidth(pt));
  let titlePt = preferredPt, lines;
  while (titlePt >= minPt) {
    const cpl = charsPerLine(titlePt);
    if (cpl < 2) { titlePt -= 2; continue; }
    lines = splitTitleLines(title, cpl);
    if (lines.length <= 3) break;
    titlePt -= 2;
  }
  if (!lines || lines.length > 3) { lines = splitTitleLines(title, charsPerLine(minPt)); titlePt = minPt; }
  return { titlePt, titleLines: lines };
}
function calcCoverSpacing(params) {
  const { titleLineCount = 1, titlePt = 36, hasSubtitle = false, hasEnglishLabel = false,
    metaLineCount = 0, fixedHeight = 800, pageHeight = 16838, marginTop = 0, marginBottom = 0 } = params;
  const SAFETY = 1200;
  const usableHeight = pageHeight - marginTop - marginBottom - SAFETY;
  const titleHeight = titleLineCount * (titlePt * 23 + 200);
  const subtitleHeight = hasSubtitle ? (12 * 23 + 600) : 0;
  const englishLabelHeight = hasEnglishLabel ? (9 * 23 + 600) : 0;
  const metaHeight = metaLineCount * (10 * 23 + 100);
  const implicitParaHeight = 3 * 300;
  const contentHeight = titleHeight + subtitleHeight + englishLabelHeight + metaHeight + fixedHeight + implicitParaHeight;
  const remainingSpace = usableHeight - contentHeight;
  const safeRemaining = Math.max(remainingSpace, 400);
  const FOOTER_MIN = 800;
  const rawTop = Math.floor(safeRemaining * 0.45);
  const rawBottom = Math.floor(safeRemaining * 0.45);
  const bottomSpacing = Math.max(rawBottom, FOOTER_MIN);
  const topSpacing = Math.max(rawTop - Math.max(0, FOOTER_MIN - rawBottom), 400);
  const midSpacing = Math.max(safeRemaining - topSpacing - bottomSpacing, 0);
  return { topSpacing, midSpacing, bottomSpacing };
}

// ---------- Cover Recipe R1 (RTL mirror) ----------
const allNoBorders = {
  top: { style: BorderStyle.NONE }, bottom: { style: BorderStyle.NONE },
  left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
  insideHorizontal: { style: BorderStyle.NONE }, insideVertical: { style: BorderStyle.NONE },
};
const noBorders = {
  top: { style: BorderStyle.NONE }, bottom: { style: BorderStyle.NONE },
  left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
};
function buildCoverR1(config) {
  const C = config.palette;
  const padL = 1200, padR = 800;
  const availableWidth = 11906 - padL - padR - 300;
  const { titlePt, titleLines } = calcTitleLayout(config.title, availableWidth, 40, 24);
  const titleSize = titlePt * 2;
  const spacing = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, hasEnglishLabel: !!config.englishLabel,
    metaLineCount: (config.metaLines || []).length,
    fixedHeight: 400,
  });
  const children = [];
  // 1. dynamic top whitespace
  children.push(new Paragraph({ spacing: { before: spacing.topSpacing } }));
  // 2. English label with accent bottom border (right-aligned → RTL mirror)
  if (config.englishLabel) {
    children.push(new Paragraph({
      alignment: AlignmentType.RIGHT,
      indent: { left: padR, right: padL },
      spacing: { after: 500 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: C.accent, space: 8 } },
      children: [new TextRun({
        text: config.englishLabel.split("").join("  "),
        size: 18, color: C.accent, font: { ascii: "Calibri", hAnsi: "Calibri" }, characterSpacing: 40,
      })],
    }));
  }
  // 3. main title lines (dynamic size, explicit line spacing per Rule 8)
  for (let i = 0; i < titleLines.length; i++) {
    children.push(new Paragraph({
      bidirectional: true, alignment: AlignmentType.START,
      indent: { left: padR, right: padL },
      spacing: { after: i < titleLines.length - 1 ? 100 : 300, line: Math.ceil(titlePt * 23), lineRule: "atLeast" },
      children: mixedRuns(titleLines[i], {
        size: titleSize, bold: true, color: C.titleColor,
      }),
    }));
  }
  // 4. subtitle
  if (config.subtitle) {
    children.push(new Paragraph({
      bidirectional: true, alignment: AlignmentType.START,
      indent: { left: padR, right: padL }, spacing: { after: 800, line: 340, lineRule: "atLeast" },
      children: mixedRuns(config.subtitle, { size: 24, color: C.subtitleColor }),
    }));
  }
  // 5. meta lines
  for (const line of (config.metaLines || [])) {
    children.push(new Paragraph({
      bidirectional: true, alignment: AlignmentType.START,
      indent: { left: padR, right: padL + 200 }, spacing: { after: 80, line: 300, lineRule: "atLeast" },
      children: [fa(line, { size: 24, color: C.metaColor })],
    }));
  }
  // 6. dynamic bottom whitespace
  children.push(new Paragraph({ spacing: { before: spacing.bottomSpacing } }));
  // 7. footer with top accent separator
  children.push(new Paragraph({
    bidirectional: true, alignment: AlignmentType.CENTER,
    indent: { left: padR, right: padL },
    border: { top: { style: BorderStyle.SINGLE, size: 2, color: C.accent, space: 8 } },
    spacing: { before: 200 },
    children: [fa(config.footerText, { size: 16, color: C.footerColor })],
  }));
  return [new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: allNoBorders,
    rows: [new TableRow({
      height: { value: 16838, rule: "exact" },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: C.bg },
        borders: noBorders,
        children,
      })],
    })],
  })];
}

// ---------- Header / Footer builders ----------
function pageHeader() {
  return new Header({
    children: [new Paragraph({
      bidirectional: true, alignment: AlignmentType.CENTER,
      spacing: { after: 60 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: "C9D4E0", space: 4 } },
      children: [fa("گزارش نهایی پیاده‌سازی MarketPlus — ۲۰۲۶-۱۲-۲۶", { size: 18, color: P.secondary })],
    })],
  });
}
function pageFooter() {
  return new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: P.secondary, font: EN_FONT })],
    })],
  });
}

// =====================================================================
// CONTENT
// =====================================================================
const S = []; // body children

// ---- 1. Executive summary ----
S.push(h1("۱. خلاصه اجرایی"));
S.push(body("این گزارش، نتیجه نهایی چرخه ده‌مرحله‌ای ارتقای پلتفرم MarketPlus را مستند می‌کند؛ از ممیزی اولیه مخزن و ریشه‌یابی خطای HTTP 502 تا بازسازی خط لوله داده، اتصال کامل به پایگاه داده Supabase، تأیید عملکرد مستقل ربات تلگرام، پاک‌سازی برند و در نهایت آزمون تمام‌عرصه محیط تولید. تمامی مواردی که در ادامه می‌خوانید بر پایه تست‌های واقعی انجام‌شده در تاریخ ۲۰۲۶-۱۲-۲۶ روی محیط عملیاتی (لایو) نوشته شده‌اند و هیچ ادعایی بدون شواهد اجرایی — پاسخ HTTP، لاگ اجرا یا خروجی پایگاه داده — ثبت نشده است."));
S.push(body("در پایان این چرخه، هر سه شاخص سلامت سرویس سبز است: اتصال Supabase برقرار (پاسخ‌گویی در حدود ۹۷۰ میلی‌ثانیه)، قیمت‌های زنده از مسیر جایگزین Bybit تأمین می‌شود و اتصال به GitHub برای اجرای دستی اسکنر فعال است. خطای 502 که انگیزه اصلی این چرخه بود، ریشه‌یابی و به‌طور قطعی رفع شد؛ علت اصلی، نبود توکن CLOUDFLARE_API_TOKEN در مخزن بود که باعث می‌شد استقرار هرگز با نسخه جدید انجام نشود. در مسیر آزمون تولید، یک باگ دیگر نیز کشف و رفع شد: نادیده‌گرفتن سرصفحه User-Agent در فراخوانی API گیت‌هاب که باعث رد شدن درخواست اجرای اسکنر (کد 403) می‌شد."));
S.push(body("اسکنر چهار‌ساعته، ارسال گزارش‌ها به تلگرام (PDF، Excel، واچ‌لیست و نمودارها) و ذخیره‌سازی نتایج در Supabase همگی به‌صورت مستقل از داشبورد و از طریق GitHub Actions اجرا می‌شوند؛ بنابراین حتی اگر وب‌سایت در دسترس نباشد، خط هشدار و ضبط سیگنال‌ها متوقف نمی‌شود. جدول ۱ تصویر لحظه‌ای وضعیت سرویس‌ها را در پایان این چرخه نشان می‌دهد."));
S.push(caption("جدول ۱ — وضعیت لحظه‌ای سرویس‌ها در پایان چرخه (۲۰۲۶-۱۲-۲۶)"));
S.push(rtlTable(
  ["سرویس", "وضعیت", "شواهد تأیید"],
  [
    ["داشبورد MarketPlus (Cloudflare Workers)", "فعال", "پاسخ HTTP 200 روی همه صفحات"],
    ["اتصال Supabase", "برقرار", "health: supabase connected، تأخیر ۹۷۱ms"],
    ["قیمت‌های زنده", "فعال", "منبع Bybit — BTC حدود ۴۸٬۸۶۴ دلار"],
    ["اجرای دستی اسکنر (Run Scan)", "فعال", "پاسخ 200 و اجرای گردش‌کار در GitHub"],
    ["ربات تلگرام", "فعال", "لاگ ارسال PDF/Excel/واچ‌لیست/نمودار"],
    ["زمان‌بند اسکنر ۴ ساعته", "فعال", "اجرای موفقScheduled در GitHub Actions"],
    ["حذف ورکر قدیمی crypto-scanner", "انجام شد", "فهرست حساب فقط marketplus را نشان می‌دهد"],
  ],
  [34, 20, 46]
));

// ---- 2. 502 root cause ----
S.push(h1("۲. ریشه‌یابی و رفع قطعی خطای HTTP 502"));
S.push(body("در شروع چرخه، آدرس داشبورد پاسخ 502 می‌داد. به‌جای پوشاندن علامت، بررسی از ریشه آغاز شد: خروجی گردش‌کار استقرار در GitHub Actions خطای صریح wrangler را نشان می‌داد: «it's necessary to set a CLOUDFLARE_API_TOKEN for wrangler to work». به بیان دیگر، استقرار خودکار از ابتدای پروژه هرگز موفق نشده بود و ورکری که در Cloudflare در دسترس بود، نسخه‌ای قدیمی و ناقص بود؛ به همین دلیل مسیرهای API یا پاسخ نمی‌دادند یا خطای دروازه (502) برمی‌گرداندند. این یافته، خطا را از یک «مشکل شبکه گذرا» به یک «نقص پیکربندی پایپ‌لاین استقرار» بازتعریف کرد."));
S.push(body("برای رفع، توکن اختصاصی Cloudflare با قالب رسمی «Edit Cloudflare Workers» ساخته شد و همراه با شناسه حساب، به‌صورت رمزنگاری‌شده در Secrets مخزن گیت‌هاب ثبت گردید. بلافاصله پس از آن، سه اجرای پیاپی استقرار (ساعت‌های 07:27 تا 07:34 UTC) که پیش‌تر با همان خطا شکست می‌خوردند، جای خود را به دو اجرای موفق داد: اجرای دستی در ساعت 08:24 و اجرای خودکار پس از push در ساعت 08:29 UTC. از همین لحظه، آدرس https://marketplus.karorealestate.workers.dev پاسخ پایدار 200 داد و تمام مسیرهای API نیز به زندگی واقعی بازگشتند."));
S.push(body("یک نکته مهم درباره آدرس نهایی: تلاش برای تغییر زیردامنه workers.dev حساب به «marketplus» با خطای API مواجه شد — «Account already has an associated subdomain» — زیرا هر حساب Cloudflare فقط یک زیردامنه مجاز دارد و زیردامنه فعلی (karorealestate) قابل تغییر نیست. بنابراین آدرس فعلی شامل این عبارت است، هرچند تمام محتوای سایت MarketPlus است. گزینه جایگزین (ساخت حساب جدید Cloudflare با زیردامنه دلخواه marketplus) در گزارش به‌عنوان اقدام اختیاری آینده ثبت شده است تا استقرار فعلی دچار وقفه نشود."));

// ---- 3. Deployment & database ----
S.push(h1("۳. استقرار، زیرساخت و پایگاه داده"));
S.push(h2("۳-۱. معماری استقرار"));
S.push(body("داشبورد با Next.js 16 و از مسیر OpenNext در قالب یک Cloudflare Worker با نام marketplus بسته‌بندی و منتشر می‌شود؛ دارایی‌های استاتیک از طریق binding نوع ASSETS سرو می‌شوند و قابلیت رصد لاگ (observability) نیز فعال است. پایپ‌لاین استقرار در فایل deploy-cloudflare.yml تعریف شده و روی هر push به شاخه main — مشروط به تغییر در مسیرهای مرتبط — به‌طور خودکار اجرا می‌شود؛ محیط اجرا شامل Node.js نسخه ۲۴ (به دلیل نیاز wrangler به zlib zstd) و Bun است. هر استقرار با سازوکار concurrency محافظت می‌شود تا دو استقرار هم‌زمان، یکدیگر را خراب نکنند."));
S.push(h2("۳-۲. اتصال Supabase و ساختار داده"));
S.push(body("در ادامه چرخه، دو مقدار محرمانه SUPABASE_URL و SUPABASE_SERVICE_KEY روی ورکر marketplus ثبت شدند و بلافاصله شاخص supabase در مسیر health به حالت connected تغییر کرد (تأخیر نخستین سنجش حدود ۹۷۱ میلی‌ثانیه). پایگاه داده شامل هشت جدول فعال است و داشبورد برای سیگنال‌ها، اخبار و داده‌های مشتقه (Funding، Open Interest، نسبت Long/Short) مستقیماً از همان جداول تغذیه می‌شود؛ یعنی داده‌ای که در تلگرام و داشبورد می‌بینید، یک منبع واحد دارد و چیزی به‌صورت محلی در مرورگر ساخته نمی‌شود."));
S.push(caption("جدول ۲ — موجودی Secrets و نقش هر یک (بدون ذکر مقادیر)"));
S.push(rtlTable(
  ["محل ذخیره", "نام متغیر", "نقش"],
  [
    ["Worker (marketplus)", "SUPABASE_URL", "آدرس پایگاه داده برای خواندن سیگنال/اخبار/مشتقات"],
    ["Worker (marketplus)", "SUPABASE_SERVICE_KEY", "دسترسی سرویس‌محور سمت سرور"],
    ["Worker (marketplus)", "GITHUB_TOKEN", "اجرای دستی اسکنر از دکمه Run Scan"],
    ["Worker (marketplus)", "GITHUB_REPO", "مسیر مخزن برای dispatch گردش‌کار اسکنر"],
    ["GitHub Actions", "CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID", "استقرار خودکار ورکر"],
    ["GitHub Actions", "TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID", "ارسال هشدار و گزارش به تلگرام"],
    ["GitHub Actions", "SUPABASE_URL / SUPABASE_SERVICE_KEY / SUPABASE_ANON_KEY", "نوشتن نتایج اسکنر"],
    ["GitHub Actions", "COINALYZE_API_KEY", "داده‌های مشتقه اسکنر"],
  ],
  [22, 40, 38], [1]
));
S.push(body("مقادیر فوق فقط در دو فروشگاه رمزنگاری‌شده رسمی زندگی می‌کنند: Secrets مخزن گیت‌هاب و Secrets ورکر Cloudflare. هیچ کلیدی در کد سمت کلاینت، باندل مرورگر یا پاسخ API منتشر نمی‌شود و در همین گزارش نیز عمداً هیچ مقداری نقل نشده است."));

// ---- 4. Market data pipeline ----
S.push(h1("۴. خط لوله داده بازار و سازوکار جایگزین‌ها"));
S.push(body("در جریان عیب‌یابی مشخص شد که خروجی (egress) ورکر Cloudflare به برخی میزبان‌ها — از جمله api.binance.com و data.vision.binance.com و همچنین coingecko — مسدود یا ناپایدار است؛ درخواست‌ها بدون پاسخ موفق رها می‌شدند و به همین دلیل شاخص prices در health شکست می‌خورد. راه‌حل، ساخت زنجیره جایگزین چندسطحی بود: ابتدا binance.vision، سپس binance.com، سپس API نقطه‌ای (Spot) نسخه ۵ Bybit — همان صرافیی که اسکنر از آن استفاده می‌کند تا داده داشبورد و اسکنر هم‌خوان بماند — و در ادامه Coinbase و در نهایت CoinGecko. هر سطح در صورت شکست، به سطح بعدی می‌افتد و منبع واقعی داده در پاسخ API ذکر می‌شود."));
S.push(body("نتیجه عملی: قیمت‌های زنده امروز از منبع bybit تأمین شد (BTC در محدوده ۴۸٬۸۶۴ و ETH در محدوده ۱٬۵۶۰ دلار در زمان تست) و مسیر market/overview نیز قیمت، تغییر ۲۴ساعته و داده‌های مشتقه را با ذکر منبع ارائه داد. همین اصل در تمام داشبورد رعایت می‌شود: فیلدهایی که اسکنر آن‌ها را ذخیره نمی‌کند (مثل ADX و ATR) به‌صورت صریح null گزارش می‌شوند و عملکرد سیگنال‌ها تا زمان تسویه واقعی، صفر نمایش داده می‌شود؛ هیچ مقدار جعلی یا حدسی در هیچ مسیری تولید نمی‌شود. این «صداقت داده» یکی از ستون‌های طراحی MarketPlus است."));
S.push(caption("جدول ۳ — زنجیره تأمین قیمت و وضعیت هر سطح از دید Worker"));
S.push(rtlTable(
  ["اولویت", "منبع", "وضعیت در محیط Worker"],
  [
    ["۱", "binance.vision", "مسدود — به سطح بعد منتقل می‌شود"],
    ["۲", "binance.com", "مسدود — به سطح بعد منتقل می‌شود"],
    ["۳", "Bybit (Spot v5)", "فعال — منبع اصلی فعلی قیمت‌ها"],
    ["۴", "Coinbase Exchange", "جانشین آماده به کار"],
    ["۵", "CoinGecko", "جانشین نهایی"],
  ],
  [14, 36, 50]
));

// ---- 5. Scanner, automation, Telegram ----
S.push(h1("۵. اسکنر، خودکارسازی و تلگرام"));
S.push(h2("۵-۱. زمان‌بندی و اجرای اسکنر"));
S.push(body("موتور اسکنر روی GitHub Actions اجرا می‌شود و نیازی به روشن بودن رایانه کاربر ندارد. گردش‌کار اصلی هر چهار ساعت (ساعت‌های 00:30 تا 20:30 UTC معادل بازه صبح تا شب تهران) کل بازار را اسکن می‌کند، نتایج را در Supabase می‌نویسد و گزارش‌ها را به تلگرام می‌فرستد. در روز گزارش، اجرای زمان‌بندی‌شده ساعت 06:26 UTC موفق بود و اجرای دستی ساعت 09:15 UTC نیز در حدود شش دقیقه کامل شد و ۱۰ سیگنال جدید (۵ لانگ و ۵ شورت) ثبت کرد. یک گردش‌کار پایش ساعتی (hourly-monitor.yml) نیز وضعیت واچ‌لیست را سبک و پیوسته بررسی می‌کند."));
S.push(h2("۵-۲. تأیید مستقل تلگرام"));
S.push(body("برای اثبات عملکرد تلگرام، لاگ کامل مرحله اجرای اسکنر (شناسه اجرای 51926910235) بازیابی و بررسی شد. خروجی لاگ به‌روشنی ارسال‌های موفق را نشان می‌دهد: فایل PDF گزارش، فایل Excel، خلاصه واچ‌لیست و نمودار اختصاصی برای نمادهای VVV، STRK، LIT، ALGO، BAT، ONDO، XPL، DOT، ZRO و NEAR — همگی با پیام «ارسال شد» و بدون هیچ خطای تلگرامی. این اجرا کاملاً خارج از داشبورد انجام شده است؛ یعنی مسیر هشدار تلگرام به uptime وب‌سایت هیچ وابستگی‌ای ندارد و این دقیقاً همان استقلالی است که در الزامات پروژه قفل شده بود."));
S.push(caption("جدول ۴ — شواهد ارسال تلگرام در اجرای ۲۰۲۶-۱۲-۲۶ (ساعت ۱۲:۵۰ تا ۱۲:۵۱ تهران)"));
S.push(rtlTable(
  ["مورد ارسالی", "وضعیت در لاگ"],
  [
    ["گزارش PDF سیگنال‌ها", "ارسال موفق — پیام «✓ PDF ارسال شد»"],
    ["گزارش Excel سیگنال‌ها", "ارسال موفق — پیام «✓ Excel ارسال شد»"],
    ["خلاصه واچ‌لیست", "ارسال موفق — پیام «✓ واچ‌لیست ارسال شد»"],
    ["نمودارهای ۱۰ نماد (VVV، STRK، LIT، ALGO، BAT، ONDO، XPL، DOT، ZRO، NEAR)", "ارسال موفق هر ده نمودار بدون خطا"],
  ],
  [52, 48]
));

// ---- 6. Debugging in this phase ----
S.push(h1("۶. عیب‌یابی‌های کلیدی این مرحله"));
S.push(h2("۶-۱. باگ دکمه Run Scan — ریشه‌یابی سرصفحه User-Agent"));
S.push(body("در آزمون تولید، دکمه Run Scan داشبورد پاسخ 503 با کد 403 از گیت‌هاب می‌داد. برای رسیدن به علت واقعی، خروجی زنده wrangler tail وصل شد و بدنه پاسخ گیت‌هاب مستقیماً خوانده شد: «Request forbidden by administrative rules. Please make sure your request has a User-Agent header». علت ریشه‌ای این بود که GitHub برای تمام درخواست‌های API وجود سرصفحه User-Agent را الزامی می‌داند، اما fetch در محیط Cloudflare Workers به‌طور پیش‌فرض هیچ User-Agentی ارسال نمی‌کند؛ در آزمون‌های محلی با curl این سرصفحه خودکار وجود داشت و همین، باگ را در تست‌های قبلی پنهان کرده بود."));
S.push(body("رفع باگ یک‌خطی و کم‌ریسک بود: افزودن سرصفحه «User-Agent: MarketPlus-Worker/2.1» به فراخوانی dispatch در مسیر api/v1/scan/run (کامیت d976183). پس از استقرار خودکار و آزمون مجدد، همان نقطه‌ای که پیش‌تر 403 می‌داد، پاسخ 200 با وضعیت triggered داد و گردش‌کار اسکنر در گیت‌هاب واقعاً به حالت اجرا رفت — یعنی نه‌فقط پاسخ HTTP، بلکه اثر عملی دکمه نیز تأیید شد. این مورد نمونه‌ای روشن از ارزش آزمون تولید واقعی است: باگی که در همه تست‌های محلی سالم بود، فقط روی محیط عملیاتی خود را نشان داد."));
S.push(h2("۶-۲. درس‌های روش عیب‌یابی"));
S.push(body("دو ابزار، کیفیت این چرخه عیب‌یابی را تعیین کردند. نخست، خواندن لاگ واقعی به‌جای حدس زدن: چه برای مسدودی egress (لاگ‌های scanner-data) و چه برای 403 گیت‌هاب (wrangler tail)، پیام خطای سمت سرویس‌دهنده مستقیماً علت را گفت و از هرگونه «فیکس کور» جلوگیری شد. دوم، تفکیک لایه‌ها: مشکل استقرار (توکن)، مشکل شبکه خروجی (egress) و مشکل پروتکل درخواست (User-Agent) سه علت مستقل بودند که هر یک با آزمون مجزا و کامیت مجزا اصلاح و مستند شدند؛ همین ریزدانه‌بندی، بازگشت‌پذیری و ردیابی تغییرها را تضمین می‌کند."));

// ---- 7. Branding ----
S.push(h1("۷. برندینگ MarketPlus و پاک‌سازی آثار قدیمی"));
S.push(body("بر اساس ممیزی متنی کل مخزن، تمام نقاط قابل مشاهده کاربر اکنون MarketPlus هستند: عنوان و توضیحات متادیتای صفحات، لوگو و منوی سرصفحه، پاورقی با شعار «Smart Crypto Market Intelligence»، تم بصری ترمینال معاملاتی و مسیرهای داخلی. آثار متنی باقی‌مانده از برند قدیمی نیز در همین چرخه پاک شد: پیام‌های راهنمای خطا در مسیر scan/run اکنون به ورکر marketplus اشاره می‌کنند، User-Agent تحلیل‌گر اخبار به MarketPlus/2.1 تغییر کرد و توضیحات wrangler.jsonc به‌روز شد (کامیت f9ea138). نام کلاس‌ها و اسکریپت‌های داخلی پایتون که هیچ ظاهر کاربری ندارند و دست‌زدن به آن‌ها ریسک بی‌مورد برای اسکنر فعال داشت، عمداً دست‌نخورده ماند."));
S.push(body("در لایه زیرساخت نیز ورکر قدیمی crypto-scanner حذف شده و فهرست اسکریپت‌های حساب Cloudflare فقط marketplus را نشان می‌دهد؛ بنابراین هیچ نسخه‌ای از کد قدیمی روی حساب اجرا نمی‌شود. دو مورد نامی باقی است که عمداً تغییر نکردند و هر دو «اسم واقعی منابع» هستند نه برند نمایشی: نام مخزن گیت‌هاب (karo7050/crypto-scanner) که تغییرش نیازمند به‌روزرسانی هم‌زمان secret مربوطه است و به‌عنوان اقدام اختیاری ثبت شده، و زیردامنه اجباری workers.dev حساب که در بخش ۲ توضیح داده شد. تغییر نام مخزن در گیت‌هاب ریدایرکت خودکار دارد، اما برای شفافیت کامل بهتر است هم‌زمان با آن، GITHUB_REPO روی ورکر و متن مستندات به‌روزرسانی شود."));

// ---- 8. Production test results ----
S.push(h1("۸. نتایج تست‌های تولید (فاز ۹)"));
S.push(body("همه آزمون‌ها در تاریخ ۲۰۲۶-۱۲-۲۶ روی آدرس عملیاتی انجام شده‌اند. برای هر مورد، روش آزمون و نتیجه ثبت شده است؛ مواردی که امروز به‌طور بصری بازبینی نشده‌اند (مثل بازبینی چشمی موبایل) صادقانه به‌عنوان «پیشنهاد بازبینی» در بخش محدودیت‌ها آمده‌اند، نه به‌عنوان آزمون موفق."));
S.push(caption("جدول ۵ — نتایج آزمون مسیرهای API داشبورد"));
S.push(rtlTable(
  ["مسیر", "متد", "نتیجه", "خلاصه پاسخ"],
  [
    ["/api/v1/health", "GET", "200", "هر سه چک سبز (supabase/prices/github)"],
    ["/api/v1/signals", "GET", "200", "سیگنال‌های واقعی با تاریخ امروز"],
    ["/api/v1/signals/active", "GET", "200", "سیگنال‌های فعال"],
    ["/api/v1/performance", "GET", "200", "صفر صادقانه تا تسویه سیگنال‌ها"],
    ["/api/v1/news", "GET", "200", "اخبار تازه با منبع و برچسب احساس"],
    ["/api/v1/market/overview", "GET", "200", "BTC/ETH + funding/OI/L-S با ذکر منبع"],
    ["/api/v1/market/coins", "GET", "200", "فهرست نمادها"],
    ["/api/v1/coins/NEAR/analysis", "GET", "200", "OI حدود ۱٫۴۷ میلیون و L/S واقعی"],
    ["/api/v1/scan/run", "POST", "200", "پس از رفع باگ — triggered واقعی"],
  ],
  [34, 10, 12, 44], [0]
));
S.push(caption("جدول ۶ — نتایج آزمون صفحات و چک‌لیست پذیرش"));
S.push(rtlTable(
  ["بند پذیرش", "نتیجه", "روش/شواهد"],
  [
    ["صفحات / ، /scanner ، /signals ، /news ، /coin/NEAR", "همه 200", "درخواست HTTP روی آدرس عملیاتی"],
    ["اسکنر موجود همچنان کار می‌کند", "تأیید", "اجرای موفق زمان‌بندی‌شده و دستی امروز"],
    ["تلگرام کار می‌کند", "تأیید", "لاگ ارسال PDF/Excel/واچ‌لیست/نمودار"],
    ["منابع جایگزین قیمت", "تأیید", "شش‌جهش به Bybit و نمایش source"],
    ["اسرار افشا نمی‌شوند", "تأیید", "Secrets فقط در فروشگاه‌های رمزنگاری‌شده"],
    ["مجوز معامله/برداشت فعال نشده", "تأیید", "تمام فراخوانی‌ها فقط endpoint عمومی و Read-Only"],
    ["استقرار موفق و پیوسته", "تأیید", "دو استقرار پیاپی موفق از push"],
    ["مهاجرت امن Supabase", "تأیید قبلی", "گردش‌کار supabase-test با نتیجه ALL PASSED"],
    ["بازبینی چشمی موبایل/دسکتاپ", "پیشنهاد بازبینی", "فریم‌ورک UI بدون تغییر؛ تست چشمی در ادامه کار"],
  ],
  [40, 16, 44]
));

// ---- 9. Security ----
S.push(h1("۹. بررسی امنیت"));
S.push(body("الگوی دسترسی پلتفرم سه‌لایه است: کلاینت مرورگر فقط با API عمومی خود ورکر حرف می‌زند و هیچ کلیدی در باندل آن نیست؛ لایه سرور (Worker) با کلید سرویس Supabase و توکن گیت‌هاب کار می‌کند که فقط در Secrets ورکر زندگی می‌کنند؛ و اجراهای اسکنر در محیط ایزوله GitHub Actions با Secrets خودِ گردش‌کار کار می‌کنند. توکن گیت‌هاب مورد استفاده، یک PAT کلاسیک با کمترین دامنه لازم (repo و workflow) است و هیچ کلید صرافی با مجوز معامله، برداشت یا انتقال در هیچ بخش سیستم وجود ندارد؛ تمام داده بازار از endpointهای عمومی و فقط‌خواندنی خوانده می‌شود و هیچ معامله‌ای در هیچ نقطه‌ای اجرا نمی‌شود."));
S.push(body("دو توصیه حفاظتی برای ادامه مسیر ثبت می‌شود: نخست، چرخش دوره‌ای توکن Cloudflare و PAT گیت‌هاب (مثلاً هر سه ماه) و در صورت تمایل، مهاجرت به PAT فاین‌گرین با محدودیت دامنه به همین مخزن؛ دوم، حفظ انضباط فعلی در عدم چاپ مقادیر Secrets در لاگ‌ها و مستندات — الگویی که در همین گزارش رعایت شده است. دسترسی ربات تلگرام نیز با TELEGRAM_CHAT_ID محدود به کاربر مجاز است و پیام‌ها هیچ کلیدی منعکس نمی‌کنند."));

// ---- 10. Limitations & roadmap ----
S.push(h1("۱۰. محدودیت‌های شناخته‌شده و کارهای باقی‌مانده"));
S.push(h2("۱۰-۱. محدودیت‌های فعلی (شفاف و بدون پنهان‌کاری)"));
S.push(caption("جدول ۷ — محدودیت‌های شناخته‌شده و گزینه رسیدگی"));
S.push(rtlTable(
  ["محدودیت", "اثر", "گزینه رسیدگی"],
  [
    ["زیردامنه workers.dev حساب قابل تغییر نیست (karorealestate)", "آدرس عمومی شامل این عبارت است", "ساخت حساب جدید Cloudflare با زیردامنه دلخواه — اختیاری"],
    ["نام مخزن گیت‌هاب هنوز crypto-scanner است", "نام مخزن با برند یکی نیست", "Rename مخزن + به‌روزرسانی GITHUB_REPO — اختیاری"],
    ["تأخیر زمان‌بند GitHub Actions در اجراهای ساعتی", "فاصله واقعی اجرای پایش ساعتی تا ۵-۶ ساعت", "افزودن cron دوم یا زمان‌بند خارجی"],
    ["مسدودی egress ورکر به برخی میزبان‌ها", "وابستگی به زنجیره جایگزین", "پایش health و افزودن منابع سالم"],
    ["ADX و ATR در Supabase ذخیره نمی‌شوند", "این دو فیلد در داشبورد null است", "افزودن ستون‌ها در اسکنر — فاز بعدی توسعه"],
    ["عملکرد سیگنال‌ها خالی است", "جدول performance صفر نشان می‌دهد", "خودکار پر می‌شود پس از تسویه سیگنال‌ها"],
  ],
  [36, 28, 36]
));
S.push(h2("۱۰-۲. نقشه راه ادامه توسعه"));
S.push(body("زیرساخت یکپارچه اکنون آماده است و گام‌های بعدی باید لایه‌های محصولی را روی همین پایه بسازند. در اولویت نخست، سامانه واچ‌لیست سه‌گانه (دستی، خودکار، معامله فعال) با وضعیت‌های NEW تا COMPLETED و همگام‌سازی دوسویه داشبورد و تلگرام قرار دارد؛ زمین بازی آن — جدول watchlist و پیام‌های تلگرام — از قبل موجود است. در اولویت دوم، ژورنال معاملات با دو نوع رکورد مجزا (ستاپ اسکنر و معامله واقعی اجراشده) همراه با تحلیل عملکرد و اتصال به عامل هوش مصنوعی تحلیل‌گر ژورنال است. در اولویت سوم، موتور هشدار جامع با شناسه رویداد و حذف تکرار برای بیست‌وسه نوع رویداد تعریف‌شده در الزامات، و سپس داشبورد عامل‌های هوشمند (گزارش‌های ساختاریافته با سطح اطمینان و داده‌های ناقص صریح)."));
S.push(body("در لایه داده، افزودن منابع جدید باید با همان قاعده «تأیید رایگان بودن، محترم شمردن محدودیت نرخ و وجود جایگزین» پیش برود: CoinGlass و Velo تنها در صورت اشتراک مجاز، CryptoQuant در سقف پلن رایگان، و منابع آن‌چینی مانند DefiLlama، Etherscan، DEX Screener و GeckoTerminal برای بخش آن‌چین. اخبار نیز هم‌اکنون از RSS منابع معتبر جمع می‌شود و افزودن GDELT، Marketaux و GNews می‌تواند پوشش را کامل‌تر کند؛ ترجمه فارسی عناوین (فیلد title_fa) نیز جای پر کردن دارد. هیچ‌یک از این موارد نیازمند تغییر معماری نیست و همگی می‌توانند به‌صورت ماژولار و در کامیت‌های کوچک افزوده شوند — بدون دست زدن به اسکنر فعال و بدون ساخت جدول تکراری در Supabase."));
S.push(body("جمع‌بندی نهایی: MarketPlus امروز یک پلتفرم زنده، متصل و قابل اعتماد است — داشبورد با داده واقعی، اسکنر خودکار با گزارش‌رسانی تلگرام، پایگاه داده یکپارچه و پایپ‌لاین استقرار بی‌دست‌کاری‌شده. بنیاد فنی برای فازهای محصولی بعدی (واچ‌لیست، ژورنال، هشدارها و عامل‌های هوشمند) فراهم است و مسیر ادامه، افزودن لایه‌ها روی همین پایه است نه بازسازی آن."));

// =====================================================================
// DOCUMENT ASSEMBLY
// =====================================================================
const doc = new Document({
  styles: {
    default: {
      document: {
        run: { font: FA_FONT, size: 24, color: P.body },
        paragraph: { spacing: { line: 312 } },
      },
      heading1: {
        run: { font: FA_FONT, size: 32, bold: true, color: P.primary },
        paragraph: { spacing: { before: 360, after: 160, line: 312 } },
      },
      heading2: {
        run: { font: FA_FONT, size: 28, bold: true, color: P.primary },
        paragraph: { spacing: { before: 260, after: 120, line: 312 } },
      },
    },
  },
  sections: [
    // Section 1: Cover (margin 0, no header/footer)
    {
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
      },
      children: buildCoverR1({
        title: "گزارش نهایی پیاده‌سازی MarketPlus",
        subtitle: "پلتفرم یکپارچه هوش تحلیل بازار کریپتو — Smart Crypto Market Intelligence",
        englishLabel: "MARKETPLUS",
        metaLines: [
          "آدرس عملیاتی: https://marketplus.karorealestate.workers.dev",
          "نسخه: 2.1.0  |  ورکر: marketplus (Cloudflare Workers + OpenNext)",
          "مخزن: github.com/karo7050/crypto-scanner  |  شاخه: main",
          "تاریخ گزارش: ۲۰۲۶-۱۲-۲۶ (۵ دی ۱۴۰۵)",
        ],
        footerText: "MarketPlus — Smart Crypto Market Intelligence  ·  سند داخلی شخصی",
        palette: P.cover,
      }),
    },
    // Section 2: TOC (Roman numerals)
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
          pageNumbers: { start: 1, formatType: NumberFormat.UPPER_ROMAN },
        },
      },
      headers: { default: pageHeader() },
      footers: { default: pageFooter() },
      children: [
        new Paragraph({
          bidirectional: true, alignment: AlignmentType.START,
          spacing: { before: 200, after: 240, line: 400, lineRule: "atLeast" },
          children: [fa("فهرست مطالب", { bold: true, size: 32, color: P.primary })],
        }),
        new TableOfContents({ hyperlink: true, headingStyleRange: "1-2" }),
        new Paragraph({
          bidirectional: true, alignment: AlignmentType.START,
          spacing: { before: 200, line: 312 },
          children: [fa("برای به‌روزرسانی شماره صفحه‌ها، پس از باز کردن سند روی فهرست راست‌کلیک کرده و گزینه Update Field را انتخاب کنید.", { italic: true, size: 18, color: P.secondary })],
        }),
      ],
    },
    // Section 3: Body (Arabic numerals, restart at 1)
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
          pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },
        },
      },
      headers: { default: pageHeader() },
      footers: { default: pageFooter() },
      children: S,
    },
  ],
});

const OUT = "/home/z/my-project/download/MarketPlus_Final_Implementation_Report_2026-12-26.docx";
Packer.toBuffer(doc).then(buf => {
  fs.writeFileSync(OUT, buf);
  console.log("WROTE", OUT, buf.length, "bytes");
});
