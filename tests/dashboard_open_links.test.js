#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard.html'), 'utf8');
// The function in force is the one from the latest migration that defines it:
// members only, no anonymous execute. Every check below reads that definition.
const accessMigration = fs.readFileSync(
  path.join(__dirname, '..', 'supabase', 'migrations', '20261223083802_b3_open_positions_members_only.sql'),
  'utf8'
).replace(/^\s*--.*$/gm, '');
const accessFunction = (accessMigration.match(
  /CREATE OR REPLACE FUNCTION public\.get_open_position_links\(\)[\s\S]*?AS \$function\$[\s\S]*?\$function\$;/
) || [])[0] || '';
const accessFunctionBody = (accessFunction.match(/AS \$function\$([\s\S]*?)\$function\$;/) || [])[1] || '';
const accessGrants = accessMigration.match(/GRANT\s[^;]*ON FUNCTION public\.get_open_position_links\(\)[^;]*;/gi) || [];
let failures = 0;

function ok(condition, message) {
  if (condition) console.log('  ok   - ' + message);
  else { console.error('  FAIL - ' + message); failures++; }
}

function extractFunction(name) {
  const marker = 'function ' + name + '(';
  const start = html.indexOf(marker);
  if (start < 0) throw new Error(name + ' not found');
  let depth = 0;
  let end = -1;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  const context = { TG_OPEN_CHAT: '3773738299', TG_OPEN_TOPIC: '4' };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end) + '\nthis.fn=' + name + ';', context);
  return context.fn;
}

console.log('RU dashboard open-position links');
ok(/<table id="openTable">[\s\S]*?data-col="entryDate">Дата открытия<\/th>\s*<th>История<\/th>/.test(html),
  'таблица открытых позиций показывает дату открытия и колонку «История»');
ok(/tgUrl:\(r\[12\]\|\|''\)\.trim\(\)/.test(html),
  'ссылка Telegram из Google Sheet остаётся резервным источником');
ok(/rpc\('get_open_position_links'\)/.test(html),
  'метаданные открытых позиций загружаются через ограниченный RPC');
ok(!/await enrichOpenTelegramLinks\(/.test(html) &&
  /fetchLivePrices\(allTrades\);\n[^\n]*\nif\(!window\._feedPublic\)enrichOpenTelegramLinks\(allTrades\)\.then\(function\(\)\{if\(seq!==window\._feedSeq\)return;renderOpenTrades\(allTrades\);renderOpenedThisWeek\(allTrades\);\}/.test(html),
  'ссылки подгружаются после отрисовки таблицы и не задерживают её');
ok(/rpc\('get_open_position_links'\);if\(seq!==window\._feedSeq\)return;/.test(html),
  'ответ со ссылками не записывается в уже заменённую загрузку');
ok(/<td>'\+t\.entryDate\+'<\/td><td>'\+telegramLink\(t\.tgUrl\)/.test(html),
  'строка позиции выводит дату и затем ссылку на сообщение открытия');
ok(/renderClosedWeekRows[\s\S]*?tvLink\(t\.tvUrl\)/.test(html),
  'у закрытых сделок сохраняется ссылка на график TradingView');

const buildTelegramUrl = extractFunction('buildTelegramUrl');
ok(buildTelegramUrl(1860) === 'https://t.me/c/3773738299/4/1860',
  'RU message ID ведёт в RU-тему для участников');
ok(buildTelegramUrl(null) === '', 'при отсутствии message ID ссылка не выдумывается');

ok(accessFunction.length > 0, 'действующее определение RPC найдено в последней миграции');
ok(/SECURITY DEFINER/i.test(accessFunction), 'RPC выполняется как SECURITY DEFINER');
ok(/message_id_en[\s\S]*message_id_ru/i.test(accessFunction), 'RPC возвращает только нужные языковые message ID');
ok(/REVOKE ALL ON FUNCTION public\.get_open_position_links\(\) FROM PUBLIC;/i.test(accessMigration),
  'EXECUTE у RPC отозван у PUBLIC');
ok(/REVOKE ALL ON FUNCTION public\.get_open_position_links\(\) FROM anon;/i.test(accessMigration),
  'EXECUTE у RPC отозван у anon');
ok(accessGrants.length === 1 && /TO authenticated, service_role;$/i.test(accessGrants[0]) &&
  !/\b(anon|public)\b/i.test(accessGrants[0].split(/\bTO\b/i)[1]),
  'EXECUTE выдан только authenticated и service_role');
ok(/\bAND \(SELECT public\.user_has_access\(\(SELECT auth\.uid\(\)\)\)\)/i.test(accessFunctionBody),
  'RPC возвращает строки только при user_has_access(auth.uid())');
ok(accessFunction.length > 0 && !/comment_(ru|en)|payload|telegram_id|user_id/i.test(accessFunction),
  'RPC не раскрывает комментарии, payload или пользовательские данные');

if (failures) process.exit(1);
console.log('\nВсе RU dashboard-link проверки пройдены.');
