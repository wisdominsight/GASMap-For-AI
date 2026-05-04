/**
 * gasmap.js
 * GAS Project Context Mapper — output AI-ready context doc
 * Usage: node gasmap.js        → full mode (dengan full code)
 *        node gasmap.js --lite → lite mode (tanpa full code, ringkasan saja)
 * Run from root folder of your GAS project (where .gs files live)
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ─── UTILS ───────────────────────────────────────────────────────────────────

function readFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

function extractFunctionNames(code) {
  const matches = [];
  // Match: function namaFungsi(, atau namaFungsi = function(, atau namaFungsi = (args) =>
  const patterns = [
    /^function\s+(\w+)\s*\(/gm,
    /^\s*(?:var|let|const)\s+(\w+)\s*=\s*function\s*\(/gm,
    /^\s*(?:var|let|const)\s+(\w+)\s*=\s*(?:\([^)]*\)|[\w]+)\s*=>/gm,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(code)) !== null) {
      if (!matches.includes(m[1])) matches.push(m[1]);
    }
  }
  return matches;
}

function extractCallMap(code, functionNames) {
  const callMap = {};

  // Match both: function foo() { and var/let/const foo = function() { / foo = () =>
  const funcPattern = /(?:^|\n)\s*(?:(?:var|let|const)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|\w+\s*=>)|(?:async\s+)?function\s+(\w+)\s*\()/g;
  const starts = [];
  let match;

  while ((match = funcPattern.exec(code)) !== null) {
    const name = match[1] || match[2];
    if (name) starts.push({ name, start: match.index });
  }

  for (let i = 0; i < starts.length; i++) {
    const name = starts[i].name;
    const start = starts[i].start;
    const end = starts[i + 1] ? starts[i + 1].start : code.length;
    const body = code.slice(start, end);

    const calls = [];
    for (const fn of functionNames) {
      if (fn === name) continue;
      const callRe = new RegExp(`(?<!function\\s{0,10})\\b${fn}\\s*\\(`, 'g');
      if (callRe.test(body)) calls.push(fn);
    }
    if (calls.length > 0) callMap[name] = calls;
  }

  return callMap;
}

function extractTriggers(code, fileName) {
  const results = [];
  const patterns = [
    { re: /\bonEdit\b/g, label: 'onEdit (simple trigger)' },
    { re: /\bonOpen\b/g, label: 'onOpen (simple trigger)' },
    { re: /\bonFormSubmit\b/g, label: 'onFormSubmit (simple trigger)' },
    { re: /\bonInstall\b/g, label: 'onInstall (simple trigger)' },
    { re: /ScriptApp\.newTrigger\s*\(\s*['"](\w+)['"]\s*\)/g, label: 'ScriptApp.newTrigger' },
    { re: /\.timeBased\(\)/g, label: 'Time-based trigger' },
    { re: /\.onEdit\(\)/g, label: 'onEdit (installable trigger builder)' },
    { re: /\.onFormSubmit\(\)/g, label: 'onFormSubmit (installable trigger builder)' },
  ];

  for (const p of patterns) {
    let m;
    while ((m = p.re.exec(code)) !== null) {
      const lineNum = code.slice(0, m.index).split('\n').length;
      const detail = m[1] ? `${p.label}: "${m[1]}"` : p.label;
      results.push({ file: fileName, line: lineNum, detail });
    }
  }

  return results;
}

function extractGoogleScriptRun(htmlCode, fileName) {
  const results = [];
  // Normalize multiline chains: collapse newlines within a google.script.run block
  // Find all occurrences of google.script.run and grab up to 5 lines after
  const lines = htmlCode.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('google.script.run')) {
      // Grab this line + next 4 lines, join, find final function call
      const chunk = lines.slice(i, i + 5).join(' ');
      // Find all .funcName( that are NOT .withSuccessHandler / .withFailureHandler / .withUserObject
      const callRe = /\.(?!withSuccessHandler|withFailureHandler|withUserObject|run\b)(\w+)\s*\(/g;
      let m;
      while ((m = callRe.exec(chunk)) !== null) {
        results.push({ file: fileName, line: i + 1, fn: m[1] });
      }
    }
  }
  return results;
}

function buildSection(title, content) {
  return `\n## ${title} ##\n\n${content}\n`;
}

function buildFileHeader(fileName) {
  return `### FILE: ${fileName} ###\n`;
}

// ─── MAIN ────────────────────────────────────────────────────────────────────

function main() {
  const projectDir = process.cwd();
  const isLite = process.argv.includes('--lite');
  const projectName = path.basename(projectDir);
  const now = new Date();
  const dateStr = now.toLocaleDateString('id-ID', {
    day: '2-digit', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  console.log(`\n🔍 gasmap.js — scanning: ${projectDir}\n`);

  // ── Collect files ──────────────────────────────────────────────────────────
  let allFiles;
  try {
    allFiles = fs.readdirSync(projectDir);
  } catch (e) {
    console.error('❌ Cannot read project folder:', e.message);
    process.exit(1);
  }

  const gsFiles  = allFiles.filter(f => (f.endsWith('.gs') || f.endsWith('.js')) && f !== 'gasmap.js').sort();
  const htmlFiles = allFiles.filter(f => f.endsWith('.html')).sort();
  const manifestFile = allFiles.find(f => f === 'appsscript.json');

  if (gsFiles.length === 0 && !manifestFile) {
    console.error('❌ Tidak ada file .gs atau appsscript.json ditemukan.');
    console.error('   Pastikan gasmap.js dijalankan di root folder GAS project.');
    process.exit(1);
  }

  // ── Build output ───────────────────────────────────────────────────────────
  const parts = [];

  // 1. HEADER
  parts.push(`# GASMAP — ${projectName}\n_Generated: ${dateStr}_\n`);

  // 2. appsscript.json
  if (manifestFile) {
    const manifestContent = readFile(path.join(projectDir, manifestFile));
    parts.push(buildSection('appsscript.json', '```json\n' + manifestContent + '\n```'));
  } else {
    parts.push(buildSection('appsscript.json', '_File tidak ditemukan._'));
  }

  // 3. File index
  const indexLines = [];
  if (gsFiles.length > 0) {
    indexLines.push('**File .gs:**');
    gsFiles.forEach((f, i) => indexLines.push(`${i + 1}. ${f}`));
  }
  if (htmlFiles.length > 0) {
    indexLines.push('\n**File .html:**');
    htmlFiles.forEach((f, i) => indexLines.push(`${i + 1}. ${f}`));
  }
  parts.push(buildSection('FILE INDEX', indexLines.join('\n')));

  // 4 & 5. Per .gs: function names + call map
  const allGsCodes = {}; // cache for later
  const allFunctionNames = {}; // per file
  const allCallMaps = {};
  const allTriggers = [];

  const funcSummaryLines = [];

  for (const gsFile of gsFiles) {
    const code = readFile(path.join(projectDir, gsFile));
    allGsCodes[gsFile] = code;

    const funcNames = extractFunctionNames(code);
    allFunctionNames[gsFile] = funcNames;

    funcSummaryLines.push(`**${gsFile}** (${funcNames.length} function)`);
    if (funcNames.length > 0) {
      funcNames.forEach(fn => funcSummaryLines.push(`  - ${fn}`));
    } else {
      funcSummaryLines.push('  _Tidak ada function ditemukan_');
    }
    funcSummaryLines.push('');
  }

  parts.push(buildSection('FUNCTION LIST PER FILE', funcSummaryLines.join('\n')));

  // 5. Call map (cross-file: gather all function names first)
  const globalFuncNames = Object.values(allFunctionNames).flat();
  const callMapLines = [];

  for (const gsFile of gsFiles) {
    const code = allGsCodes[gsFile];
    const callMap = extractCallMap(code, globalFuncNames);
    allCallMaps[gsFile] = callMap;

    if (Object.keys(callMap).length > 0) {
      callMapLines.push(`**${gsFile}:**`);
      for (const [caller, callees] of Object.entries(callMap)) {
        callMapLines.push(`  ${caller}() → ${callees.map(c => c + '()').join(', ')}`);
      }
      callMapLines.push('');
    }
  }

  parts.push(buildSection(
    'FUNCTION CALL MAP',
    callMapLines.length > 0 ? callMapLines.join('\n') : '_Tidak ada cross-call terdeteksi._'
  ));

  // 6. Trigger detection
  for (const gsFile of gsFiles) {
    const triggers = extractTriggers(allGsCodes[gsFile], gsFile);
    allTriggers.push(...triggers);
  }

  const triggerLines = allTriggers.length > 0
    ? allTriggers.map(t => `- **${t.file}** (line ${t.line}): ${t.detail}`)
    : ['_Tidak ada trigger terdeteksi._'];

  parts.push(buildSection('TRIGGER DETECTION', triggerLines.join('\n')));

  // 7. google.script.run calls from .html
  const allGsrCalls = [];
  const allHtmlCodes = {};

  for (const htmlFile of htmlFiles) {
    const code = readFile(path.join(projectDir, htmlFile));
    allHtmlCodes[htmlFile] = code;
    const calls = extractGoogleScriptRun(code, htmlFile);
    allGsrCalls.push(...calls);
  }

  const gsrLines = allGsrCalls.length > 0
    ? allGsrCalls.map(c => `- **${c.file}** (line ${c.line}): google.script.run → \`${c.fn}()\``)
    : ['_Tidak ada google.script.run terdeteksi._'];

  parts.push(buildSection('GOOGLE.SCRIPT.RUN CALLS (HTML → GAS)', gsrLines.join('\n')));

  // 7.5 MANUAL TRIGGERS NOTE (lite mode only)
  if (isLite) {
    parts.push(buildSection(
      'MANUAL TRIGGERS NOTE',
      '⚠️ Trigger detection hanya mendeteksi trigger yang di-setup via kode (ScriptApp.newTrigger).\n' +
      'Trigger yang di-set manual via Apps Script UI tidak terdeteksi otomatis.\n' +
      'Tambahkan trigger manual kamu di sini jika perlu konteks lengkap.'
    ));
  }

  // 8. GS code — full or summary
  if (isLite) {
    const gsLiteLines = [];
    for (const gsFile of gsFiles) {
      const code = allGsCodes[gsFile];
      const lineCount = code.split('\n').length;
      const sizeKb = Math.round(Buffer.byteLength(code, 'utf8') / 1024);
      gsLiteLines.push(buildFileHeader(gsFile));
      gsLiteLines.push(`Baris: ${lineCount} | Ukuran: ~${sizeKb}kb\n`);
    }
    parts.push(buildSection('FULL GS CODE', gsLiteLines.join('\n')));
  } else {
    const gsCodeParts = [];
    for (const gsFile of gsFiles) {
      gsCodeParts.push(buildFileHeader(gsFile));
      gsCodeParts.push('```javascript\n' + allGsCodes[gsFile] + '\n```\n');
    }
    parts.push(buildSection('FULL GS CODE', gsCodeParts.join('\n')));
  }

  // 9. HTML code — full or summary
  if (htmlFiles.length > 0) {
    if (isLite) {
      const htmlLiteLines = [];
      for (const htmlFile of htmlFiles) {
        const code = allHtmlCodes[htmlFile];
        const lineCount = code.split('\n').length;
        const sizeKb = Math.round(Buffer.byteLength(code, 'utf8') / 1024);
        htmlLiteLines.push(buildFileHeader(htmlFile));
        htmlLiteLines.push(`Baris: ${lineCount} | Ukuran: ~${sizeKb}kb\n`);
      }
      parts.push(buildSection('FULL HTML CODE', htmlLiteLines.join('\n')));
    } else {
      const htmlCodeParts = [];
      for (const htmlFile of htmlFiles) {
        htmlCodeParts.push(buildFileHeader(htmlFile));
        htmlCodeParts.push('```html\n' + allHtmlCodes[htmlFile] + '\n```\n');
      }
      parts.push(buildSection('FULL HTML CODE', htmlCodeParts.join('\n')));
    }
  } else {
    parts.push(buildSection('FULL HTML CODE', '_Tidak ada file .html._'));
  }

  // ── Write output ──────────────────────────────────────────────────────────
  const outputContent = parts.join('\n');
  const outputFileName = isLite ? 'GASMAP_LITE.md' : 'GASMAP_OUTPUT.md';
  const outputPath = path.join(projectDir, outputFileName);

  fs.writeFileSync(outputPath, outputContent, 'utf8');
  console.log(`✅ Output ditulis: ${outputFileName}`);

  // ── Copy to clipboard (Windows) ────────────────────────────────────────────
  const tempFile = path.join(projectDir, '_gasmap_tmp.txt');
  try {
    fs.writeFileSync(tempFile, outputContent, 'utf8');
    execSync(`type "${tempFile}" | clip`, { shell: 'cmd.exe' });
    fs.unlinkSync(tempFile);
    console.log('📋 Konten berhasil di-copy ke clipboard.\n');
  } catch (e) {
    console.warn('⚠️  Clipboard copy gagal (mungkin bukan Windows CMD).');
    console.warn('   Manual copy dari file:', outputFileName);
    if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  const totalFuncs = Object.values(allFunctionNames).flat().length;
  const totalTriggers = allTriggers.length;
  const totalGsr = allGsrCalls.length;
  const outputSizeKb = Math.round(Buffer.byteLength(outputContent, 'utf8') / 1024);

  console.log('─────────────────────────────────────');
  console.log(`📁 Project  : ${projectName}`);
  console.log(`📦 Mode     : ${isLite ? 'LITE' : 'FULL'}`);
  console.log(`📝 Output   : ${outputFileName}`);
  console.log(`📏 Ukuran   : ${outputSizeKb} kb`);
  console.log(`📄 .gs files: ${gsFiles.length} | .html: ${htmlFiles.length}`);
  console.log(`⚙️  Functions: ${totalFuncs}`);
  console.log(`🔔 Triggers : ${totalTriggers}`);
  console.log(`🔗 GSR calls: ${totalGsr}`);
  console.log('─────────────────────────────────────');
  console.log(`\nPaste ${outputFileName} atau clipboard ke AI fresh session. Selesai!\n`);
}

main();
