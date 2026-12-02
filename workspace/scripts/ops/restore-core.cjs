"use strict";

/**
 * OPS-01A/01C 共用的恢复内核：备份改写与克隆库校验。
 *
 * 为什么必须只有一份：这两段是数据安全的关键判定——改写不彻底就会把
 * 「验证备份」变成「覆盖源库」，校验放水就会给出一个看起来合格、实际什么都没验的结论。
 * 两处各留一份拷贝时，将来修好一处、另一处照旧漏，而漏的那次才是事故。
 *
 * 本模块只做**纯文本改写**与**基于注入的校验**（SQL 执行器由调用方传入），
 * 因此可以被专项直接断言，不需要真库。
 */

const { OpsTargetError } = require("./dedicated-env.cjs");

/**
 * 把 `mysqldump --databases` 产物改写成指向 `targetDatabase`，并拒绝仍指向源库的产物。
 *
 * 改写三处：`CREATE DATABASE`（整条删掉，库由调用方先建好）、`USE`、限定名
 * `` `src`.`table` ``。只改前两处不够——限定名会让单条语句仍然落到源库。
 *
 * 残留检查只看**可执行**语句：mysqldump 的头部与分节注释里也有库名
 * （`-- Current Database: ...`），那些不会被执行，不该因此拒绝一份好备份。
 * 但以 `!` 开头的 MySQL 版本注释是会被执行的，必须保留并一起扫描。
 * 按mysqldump的词法边界扫描；字符串、转义和普通注释原字节保持，不能全局替换库名。
 */
function rewriteBackupForTarget(sqlText, sourceDatabase, targetDatabase) {
  if (!sourceDatabase || !targetDatabase) {
    throw new OpsTargetError("改写备份需要同时给出源库与目标库名");
  }
  if (sourceDatabase === targetDatabase) {
    throw new OpsTargetError("目标库与源库同名，拒绝改写——那是覆盖源库，不是恢复到克隆库");
  }
  if (![sourceDatabase, targetDatabase].every(value => /^[A-Za-z0-9_]{1,64}$/u.test(value)))
    throw new OpsTargetError("改写备份只接受安全数据库标识符");
  const sql = String(sqlText), replacements = new Map();
  let statement = [], noBackslash = false, ansiQuotes = false, restoredMode = false;
  const fail = () => { throw new OpsTargetError("备份脚本含无法安全改写的可执行语句，拒绝导入以免写回源库"); };
  const word = (token, value) => token?.kind === "word" && token.value.toUpperCase() === value;
  const source = token => token && ["word", "identifier"].includes(token.kind)
    && token.value.toLowerCase() === sourceDatabase.toLowerCase();
  const replace = token => {
    if (token.kind !== "identifier" || token.value !== sourceDatabase) fail();
    replacements.set(token.start, { end: token.end, text: `\`${targetDatabase}\`` });
  };
  const finish = () => {
    if (!statement.length) return;
    const tokens = statement; statement = [];
    // mysqldump结尾恢复会话原模式；此后仅允许继续恢复SET，不在未知词法模式下处理业务SQL。
    if (restoredMode && !word(tokens[0], "SET")) fail();
    if (word(tokens[0], "DELIMITER") || ["PREPARE", "EXECUTE"].some(key => word(tokens[0], key))) fail();
    if (["CREATE", "ALTER", "DROP"].some(key => word(tokens[0], key))
      && (word(tokens[1], "DATABASE") || word(tokens[1], "SCHEMA"))) {
      let index = 2;
      if (word(tokens[index], "IF") && word(tokens[index + 1], "NOT") && word(tokens[index + 2], "EXISTS")) index += 3;
      else if (word(tokens[index], "IF") && word(tokens[index + 1], "EXISTS")) index += 2;
      if (source(tokens[index])) {
        if (!word(tokens[0], "CREATE") || tokens[index].kind !== "identifier" || tokens[index].value !== sourceDatabase) fail();
        // 只删除可执行token；夹在声明中的普通注释、版本注释边界和空白保持原字节。
        for (const token of tokens) replacements.set(token.start, { end: token.end, text: "" });
        return;
      }
    }
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], next = tokens[i + 1];
      if (source(token) && (word(tokens[i - 1], "USE") || next?.value === ".")) {
        // 原入口只支持紧邻的反引号限定名；空白/其它形态仍拒绝，不能放宽旧残余引用门禁。
        if (next?.value === "." && token.end !== next.start) fail();
        replace(token);
      } else if (source(token) && (word(tokens[i - 1], "DATABASE") || word(tokens[i - 1], "SCHEMA"))) fail();
      if (!word(token, "SQL_MODE") || next?.value !== "=" || tokens[i - 1]?.value === "@") continue;
      const value = tokens[i + 2];
      if (!word(tokens[0], "SET")) fail();
      if (value?.kind === "string" && /^[A-Za-z0-9_,]*$/u.test(value.value)) {
        const modes = new Set(value.value.toUpperCase().split(","));
        noBackslash = modes.has("NO_BACKSLASH_ESCAPES"); ansiQuotes = modes.has("ANSI_QUOTES") || modes.has("ANSI");
      } else if (value?.value === "@" && word(tokens[i + 3], "OLD_SQL_MODE")) restoredMode = true;
      else fail();
    }
    // 复核未改写的源引用，包括版本注释里的可执行片段；字符串和普通注释没有进入引用判断。
    for (let i = 0; i < tokens.length; i++) if (source(tokens[i]) && !replacements.has(tokens[i].start)
      && (tokens[i + 1]?.value === "." || ["USE", "DATABASE", "SCHEMA"].some(key => word(tokens[i - 1], key)))) fail();
  };
  const scan = (start, end, versionBody = false) => {
    for (let i = start; i < end;) {
      const char = sql[i];
      if (/\s/u.test(char)) { i++; continue; }
      if (char === "#" || sql.startsWith("--", i) && (i + 2 === end || /[\s\x00-\x1f]/u.test(sql[i + 2]))) {
        const newline = sql.indexOf("\n", i); i = newline < 0 ? end : Math.min(end, newline + 1); continue;
      }
      if (sql.startsWith("/*", i)) {
        const close = sql.indexOf("*/", i + 2);
        if (close < 0 || close >= end || versionBody) fail();
        if (sql[i + 2] === "!") {
          let body = i + 3;
          while (body < close && /[0-9]/u.test(sql[body])) body++;
          scan(body, close, true);
        }
        i = close + 2; continue;
      }
      const begin = i;
      if (char === "'" || char === '"' || char === "`") {
        const identifier = char === "`" || char === '"' && ansiQuotes;
        let value = "", closed = false; i++;
        while (i < end) {
          if (sql[i] === char) {
            if (sql[i + 1] === char) { value += char; i += 2; continue; }
            i++; closed = true; break;
          }
          if (!identifier && !noBackslash && sql[i] === "\\") {
            if (i + 1 >= end) fail();
            value += sql.slice(i, i + 2); i += 2;
          } else value += sql[i++];
        }
        if (!closed) fail();
        statement.push({ start: begin, end: i, kind: identifier ? "identifier" : "string", value }); continue;
      }
      if (char === ";") { finish(); i++; continue; }
      if (/[A-Za-z0-9_$\u0080-\uffff]/u.test(char)) {
        while (i < end && /[A-Za-z0-9_$\u0080-\uffff]/u.test(sql[i])) i++;
        statement.push({ start: begin, end: i, kind: "word", value: sql.slice(begin, i) });
      } else { statement.push({ start: i, end: ++i, kind: "symbol", value: char }); }
    }
  };
  scan(0, sql.length); finish();
  let output = "", offset = 0;
  for (const [start, change] of [...replacements].sort(([a], [b]) => a - b)) {
    output += sql.slice(offset, start) + change.text; offset = change.end;
  }
  return output + sql.slice(offset);
}

/**
 * 业务抽样清单。表名取自实际 schema（Prisma 未 @@map 的模型是 PascalCase）。
 *
 * 与迁移账本分开：升级后 `_prisma_migrations` **必然**增长，把它混进
 * 「行数必须一致」的比对里，会让一次成功的升级被判成失败（实测踩过）。
 */
const BUSINESS_SAMPLE_TABLES = ["Tenant", "business_workspaces", "customer_profiles"];

/** 恢复校验（升级前）用的完整抽样：业务表 + 迁移账本，两者都应与源库一致。 */
const SAMPLE_TABLES = [...BUSINESS_SAMPLE_TABLES, "_prisma_migrations"];

/**
 * 比对克隆库与源库：表数量、已应用迁移条数、抽样表行数。
 *
 * `query` 由调用方注入（`(statement) => string`），因此本函数可在无库环境下被断言。
 * `expectSameMigrations` 为假时跳过表数量与迁移条数的**相等**判定——升级演练会
 * 故意让克隆库多出迁移与表，那时相等才是异常。
 * `sampleTables` 允许升级后只比业务表：迁移账本的增长是升级的结果，不是数据丢失。
 */
function verifyClone(query, sourceDatabase, targetDatabase, { expectSameMigrations = true, sampleTables = SAMPLE_TABLES } = {}) {
  const countTables = (db) => Number(query(`SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${db}'`));
  const sourceTables = countTables(sourceDatabase);
  const targetTables = countTables(targetDatabase);
  if (!targetTables) throw new OpsTargetError(`克隆库 ${targetDatabase} 没有任何表，导入未生效`);

  const migrationsOf = (db) => Number(query(`SELECT COUNT(*) FROM \`${db}\`._prisma_migrations WHERE finished_at IS NOT NULL`));
  const sourceMigrations = migrationsOf(sourceDatabase);
  const targetMigrations = migrationsOf(targetDatabase);
  if (expectSameMigrations) {
    if (sourceTables !== targetTables) {
      throw new OpsTargetError(`表数量不一致：源库 ${sourceTables}，克隆库 ${targetTables}`);
    }
    if (sourceMigrations !== targetMigrations) {
      throw new OpsTargetError(`迁移记录不一致：源库 ${sourceMigrations}，克隆库 ${targetMigrations}`);
    }
  }

  const rows = [];
  for (const table of sampleTables) {
    const exists = query(`SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${targetDatabase}' AND table_name='${table}'`);
    if (Number(exists) === 0) continue;
    const a = Number(query(`SELECT COUNT(*) FROM \`${sourceDatabase}\`.\`${table}\``));
    const b = Number(query(`SELECT COUNT(*) FROM \`${targetDatabase}\`.\`${table}\``));
    if (a !== b) throw new OpsTargetError(`表 ${table} 行数不一致：源库 ${a}，克隆库 ${b}`);
    rows.push(`${table}=${b}`);
  }
  // 一张都没比上就说明抽样清单和真实 schema 脱节了。此时「行数一致」是空话，
  // 让它通过等于给出一个看起来合格、实际什么都没验的结论。
  if (!rows.length) {
    throw new OpsTargetError(`抽样表在克隆库中全部不存在（清单：${sampleTables.join("、")}），无法证明数据已恢复`);
  }
  return { sourceTables, targetTables, sourceMigrations, targetMigrations, sampled: rows };
}

module.exports = { SAMPLE_TABLES, BUSINESS_SAMPLE_TABLES, rewriteBackupForTarget, verifyClone };
