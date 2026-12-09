// Invented fixture for the report email tests and the preview script.
// Shapes follow the rows analytics-email-render reads from the database.
// No real subscribers, addresses or tokens here.
const IMG = 'https://obujqvqqmyfcfflhqvud.supabase.co/storage/v1/object/public/analytics-charts/2026-12/';
const CHARTS = [
  '1796746742776-8562c8a997b1d540.png', '1796747043568-8f44f1775ba9f293.png', '1796747480038-b90f56a34bc23741.png',
  '1796747708774-aff23031324f0914.png', '1796747916829-d7851b9ecef4386d.png', '1796748096356-8401ef9a7788368a.png',
  '1796748251515-398514f373c81ed8.png', '1796748550371-88071e54665fc39f.png', '1796748715323-4cec5aa0223e5bf8.png',
  '1796748949578-14a9f7e155b2c3c5.png',
].map(f => IMG + f);
const COVER = IMG + '1796750865591-7a3a3f69f1f6d638.png';

// Service garbage that once ended up in a chart caption (2 401 chars in total).
const JUNK_HEAD = 'Рентабельность (%): «Великолепная семёрка» против S&P 493 (Источник: Apollo)   ';
const JUNK_TAIL = [
  'Лента / Timeline · Серия 5', 'Headline · EN: Margins of the Magnificent Seven versus the S&P 493',
  'Body · Draft text of the English version goes here.', 'Заголовок · RU', 'Текст · черновик', 'Хэштеги: #SP500 #margins #AI',
  'Show me the rest of this series', 'Give me the summary of this chart', 'Translate the chart into Russian', '// CHART 04 image.jpg',
].join('   ');
const JUNK_CAPTION = (JUNK_HEAD + JUNK_TAIL + '   ' + 'черновик '.repeat(400)).slice(0, 2401);

const S = [
  ['Рост S&P 500 держится на завышенных ожиданиях по прибыли',
   'С 2018 года индекс S&P 500 и консенсус-прогноз прибыли на ближайшие 12 месяцев шли почти вровень. На 2028 год рынок закладывает дальнейший рывок.\n\nКогда котировки опираются на оптимистичные расчёты аналитиков, запас прочности сужается. Главный риск: ожидания по доходам начнут снижаться, пока стоимость денег остаётся высокой.',
   'The S&P 500 rally rests on stretched earnings expectations',
   'Since 2018 the S&P 500 and the consensus 12-month forward earnings estimate have moved almost in lockstep. For 2028 the market is pricing in another leg higher.\n\nWhen prices lean on optimistic analyst models, the margin of safety narrows. The main risk is that revenue expectations start to fall while the cost of money stays high.',
   'S&P 500: прогноз прибыли на 2028 год уходит выше цены (Источник: Goldman Sachs)', 'S&P 500: 2028 earnings forecast moves above price (Source: Goldman Sachs)'],
  ['До 70% ожидаемого роста прибыли S&P 500 приходится всего на десять компаний',
   'Концентрация прогнозов на рынке США достигла крайних значений: десять крупнейших эмитентов дают большую часть ожидаемого прироста.\n\nЕсли хотя бы две-три из них разочаруют, индекс в целом почувствует это сильнее, чем в прежние циклы.',
   'Up to 70% of expected S&P 500 earnings growth comes from just ten companies',
   'Forecast concentration in the US market has reached extremes: the ten largest issuers deliver most of the expected increase.\n\nIf even two or three of them disappoint, the index will feel it more than in earlier cycles.',
   'Вес десятки: 10 компаний обеспечивают основную долю роста прибыли S&P 500 (Источник: FactSet)', 'Top ten weight in S&P 500 earnings growth (Source: FactSet)'],
  ['Чистая рентабельность полупроводников приближается к 50%',
   'Чистая рентабельность сектора за четыре квартала выросла вдвое быстрее рынка в целом. Закладывать такую маржу как норму рискованно.',
   'Semiconductor net margins are approaching 50%',
   'Trailing four-quarter net margin of the sector has grown twice as fast as the market. Treating such a margin as the norm is risky.',
   'Чистая рентабельность за 4 квартала: S&P 500 и полупроводники (Источник: Goldman Sachs)', 'Net margin, trailing 4 quarters: S&P 500 and semiconductors (Source: Goldman Sachs)'],
  ['Рекордная рентабельность рынка США держится всего на семи компаниях',
   'Взлёт рентабельности американских корпораций выглядит скромнее, если убрать семь крупнейших технологических компаний из расчёта.',
   'Record US profit margins rest on just seven companies',
   'The surge in US corporate profitability looks much more modest once the seven largest tech companies are removed from the calculation.',
   JUNK_CAPTION, 'Margins (%): Magnificent Seven vs S&P 493 (Source: Apollo)'],
  ['Одна только NVIDIA должна обеспечить 27% роста прибыли всего S&P 500 в 2027 году',
   'По данным FactSet, десять крупнейших компаний дают 68% консенсус-роста прибыли. Вклад NVIDIA в этом списке самый большой.',
   'NVIDIA alone is expected to deliver 27% of S&P 500 earnings growth in 2027',
   'According to FactSet, the ten largest companies deliver 68% of consensus earnings growth. NVIDIA contributes the most on that list.',
   'Вклад топ-10 компаний в консенсус-прогноз роста прибыли S&P 500 (2026–2028) (Источник: FactSet)', 'Top-10 contribution to consensus S&P 500 earnings growth, 2026-2028 (Source: FactSet)'],
  ['Аналитики третий квартал подряд повышают прогнозы прибыли вместо обычного снижения',
   'Как правило, в первые два месяца квартала аналитики снижают ожидания. Сейчас картина обратная, и это нетипично для поздней стадии цикла.',
   'Analysts are raising earnings forecasts for the third quarter in a row instead of cutting them',
   'Normally analysts trim expectations during the first two months of a quarter. The picture is now reversed, which is unusual for a late-cycle market.',
   'Изменение квартального прогноза EPS S&P 500 за первые 2 месяца квартала (Источник: Bloomberg)', 'Change in quarterly S&P 500 EPS forecast over the first 2 months of the quarter (Source: Bloomberg)'],
  ['Консенсус ждёт от облачных гигантов 2 трлн долларов денежного потока к 2030 году',
   'Аналитики закладывают в модели взрывной рост доходов крупнейших облачных компаний. Расходы на инфраструктуру растут почти так же быстро.',
   'Consensus expects $2 trillion of cash flow from the cloud giants by 2030',
   'Analysts model explosive revenue growth for the largest cloud companies. Infrastructure spending is rising almost as fast.',
   "Hyperscalers' Cash Flows and Capex (2021–2030E) (Source: Apollo)", 'Операционный денежный поток и капзатраты гиперскейлеров (2021–2030E) (Источник: Apollo)'],
  ['Рост денежных потоков от ИИ достаётся его продавцам, а не покупателям',
   'В прогнозах на 2028 год проявился перекос: операционный денежный поток растёт у поставщиков ИИ, а у его потребителей почти стоит на месте.',
   'AI cash flow growth goes to the sellers, not the buyers',
   'The 2028 forecasts show a skew: operating cash flow grows at AI suppliers while their customers are almost flat.',
   'Операционный денежный поток по секторам: 2025 против 2028E (Источник: Apollo)', 'Operating cash flow by sector: 2025 vs 2028E (Source: Apollo)'],
  ['Прибыль S&P 500 заметно оторвалась от своего 50-летнего тренда',
   'Фактическая прибыль на акцию поднялась значительно выше долгосрочной линии роста. Исторически такие отрывы заканчивались возвратом к тренду.',
   'S&P 500 earnings have pulled well above their 50-year trend',
   'Actual earnings per share have climbed far above the long-term growth line. Historically such gaps ended in a return to trend.',
   'Фактическая прибыль S&P 500 и долгосрочный тренд с 1975 года (Источник: Edwards)', 'S&P 500 actual earnings and long-term trend since 1975 (Source: Edwards)'],
  ['Замедление роста прибыли S&P 500 с 40% до 10% диктует сам номинальный ВВП',
   'По расчётам Goldman Sachs, темпы роста прибыли должны резко замедлиться вслед за номинальным ВВП. Это базовый сценарий, а не пессимистичный.',
   'The slowdown of S&P 500 earnings growth from 40% to 10% is dictated by nominal GDP itself',
   'Goldman Sachs estimates that earnings growth has to slow sharply as nominal GDP does. This is the base case, not a pessimistic one.',
   'Рост прибыли S&P 500 и номинального ВВП США с 1986 года (Источник: Goldman)', 'S&P 500 earnings growth and US nominal GDP since 1986 (Source: Goldman)'],
];

const LEAD_RU = 'Десять компаний обеспечивают 70% ожидаемого роста прибыли S&P 500, для полупроводников закладывают чистую маржу около 50%, а гиперскейлерам прогнозируют 2 трлн долларов денежного потока. Похоже, возврат к среднему и номинальный ВВП больше не работают.\n\nВ этом обзоре мы разбираем самые агрессивные прогнозы Уолл-стрит по прибылям, растущий разрыв между продавцами и покупателями ИИ и риски возврата к долгосрочным трендам.';
const LEAD_EN = 'Ten companies deliver 70% of the expected S&P 500 earnings growth, semiconductors are priced for net margins near 50%, and hyperscalers are forecast to generate $2 trillion of cash flow. Mean reversion and nominal GDP seem to have stopped working.\n\nThis review walks through the most aggressive Wall Street earnings forecasts, the widening gap between sellers and buyers of AI, and the risks of a return to long-term trends.';

// options.clean: no data defects (fixed captions, EN chart for every section).
// options.conclusion: add an open key-takeaway section; options.closedBody: fill the closed section with text.
function rows(options = {}) {
  const report = {
    id: 'fixture-report', slug: '2026-12-08-fixture', report_date: '2026-12-08', report_type: 'weekly',
    title_ru: 'ОЦЕНКА БЕЗ ПРАВА НА ОШИБКУ: ОПОРА НА ДЕСЯТЕРЫХ', title_en: 'Priced for Perfection, Anchored by Ten',
    subtitle_ru: LEAD_RU, subtitle_en: LEAD_EN, tags: ['earnings', 'sp500', 'ai'],
    cover_image_url: options.noCover ? null : COVER, cover_image_url_ru: null, cover_image_url_en: null, status: 'published',
  };
  if (options.noLead) { report.subtitle_ru = ''; report.subtitle_en = ''; }
  const sections = S.map((s, i) => ({
    position: i, is_conclusion: false,
    section_label_ru: i === 9 ? '010  ' : String(i + 1).padStart(2, '0') + '  ', section_label_en: String(i + 1).padStart(2, '0') + '  ',
    headline_ru: s[0], body_ru: s[1], headline_en: s[2], body_en: s[3],
    chart_image_url: null, chart_caption_ru: null, chart_caption_en: null,
    chart_images: [{ url: CHARTS[i], url_en: i === 2 ? null : CHARTS[i], caption_ru: s[4], caption_en: s[5] }],
    is_public: true, linked_post_id: null,
  }));
  if (options.clean) {
    report.title_ru = 'Оценка без права на ошибку: опора на десятерых';
    for (const sec of sections) for (const ch of sec.chart_images) ch.url_en = ch.url_en || ch.url;
    sections[3].chart_images[0].caption_ru = JUNK_HEAD.trim();
    sections[6].chart_images[0].caption_ru = 'Денежные потоки и капзатраты гиперскейлеров, 2021–2030E (Источник: Apollo)';
    sections[6].chart_images[0].caption_en = "Hyperscalers' cash flows and capex, 2021-2030E (Source: Apollo)";
  }
  // Closed, empty section that has only a label (the lone line at the end of the 08.12 email).
  sections.push({
    position: 10, is_conclusion: false,
    section_label_ru: 'Структура тренда и наши ожидания по SMH', section_label_en: 'Trend structure and our SMH outlook',
    headline_ru: '', body_ru: options.closedBody ? 'SECRET-CLOSED-BODY-RU Закрытый текст для подписчиков.' : '', headline_en: '', body_en: options.closedBody ? 'SECRET-CLOSED-BODY-EN Members-only text.' : '',
    chart_image_url: null, chart_caption_ru: null, chart_caption_en: null, chart_images: [],
    is_public: false, linked_post_id: 'fixture-post',
  });
  if (options.conclusion) {
    sections.push({
      position: 11, is_conclusion: true, section_label_ru: '', section_label_en: '',
      headline_ru: 'Рынок оплачивает идеальный сценарий', headline_en: 'The market is paying for the perfect scenario',
      body_ru: 'Высокие оценки оправданы только при безупречном исполнении прогнозов десяткой лидеров. Мы сохраняем осторожность и ждём подтверждения в отчётностях.',
      body_en: 'High valuations are justified only if the ten leaders execute flawlessly. We stay cautious and wait for confirmation in the earnings reports.',
      chart_image_url: null, chart_caption_ru: null, chart_caption_en: null, chart_images: [], is_public: true, linked_post_id: null,
    });
  }
  if (options.emptyOpen) {
    sections.push({
      position: 12, is_conclusion: false, section_label_ru: '011', section_label_en: '011', headline_ru: '  ', body_ru: '', headline_en: '', body_en: '',
      chart_image_url: null, chart_caption_ru: null, chart_caption_en: null, chart_images: [], is_public: true, linked_post_id: null,
    });
  }
  return { report, sections };
}

// Fake supabase client with the select().eq().single() / select().eq().order() chain used by fetchReport.
function makeDb(r) {
  return { from: table => ({ select: () => ({ eq: () => table === 'analytics_reports'
    ? { single: async () => ({ data: r.report }) }
    : { order: async () => ({ data: r.sections }) } }) }) };
}

module.exports = { rows, makeDb, JUNK_CAPTION, COVER, CHARTS };
