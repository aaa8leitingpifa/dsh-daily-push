window.__ModuleLoader__.load({
  id: 'dsh-daily-push',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    /* ───────────────────────── 数据常量 ───────────────────────── */

    const REGISTRY_URL = '/dsh-recommend/registry.json';
    /** 咨询功能（宿主半 index.js 提供的同源端点）——探针阶段先只做自检。*/
    const CONSULT_HEALTH_URL = '/api/daily-consult.health';
    const CONSULT_ASK_URL = '/api/daily-consult';
    const GITHUB_SEARCH_URL =
      'https://api.github.com/search/repositories?q=' +
      encodeURIComponent('topic:dsh-plugin') +
      '&sort=stars&order=desc&per_page=30';

    /** 榜单停更后，「今日精选」靠这个实时搜：近 7 天有 push 的 dsh 插件，按最近更新排序。*/
    function githubRecentUrl() {
      const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
      return (
        'https://api.github.com/search/repositories?q=' +
        encodeURIComponent('topic:dsh-plugin pushed:>=' + since) +
        '&sort=updated&order=desc&per_page=30'
      );
    }
    /** 实时结果在内存里放 10 分钟，避免每次切标签都打 GitHub。*/
    const GH_RECENT_TTL = 10 * 60 * 1000;
    let ghRecentCache = { at: 0, items: null };

    /** 本地快照：上一次打开时每颗仓库的 star 数，用来算「涨得最快」。*/
    const SNAPSHOT_KEY = 'dsh-daily-push:stars:v1';
    /** 「新出现」的判定窗口（天）。上游数据可能停更，窗口给宽一点。*/
    const NEW_WINDOW_DAYS = 60;
    /** 「今日精选」只挑最近还有动静的仓库。*/
    const FRESH_WINDOW_DAYS = 30;

    /* ── 「今日精选」权重：星 45 / 活跃 30 / 新 25 ──
       三项各自归一到 0..1 再加权 ×100；改这三个数就能调偏好。*/
    const W_STAR = 0.45;
    const W_ACT = 0.3;
    const W_NEW = 0.25;

    function scoreRepo(p) {
      const stars = Number(p.stars) || 0;
      const starS = Math.min(1, Math.log10(stars + 1) / 3); // 1000★ = 满分
      const dPush = daysBetween(p.pushedAt);
      const actS =
        dPush <= 1 ? 1 : dPush <= 3 ? 0.85 : dPush <= 7 ? 0.7 :
        dPush <= 14 ? 0.5 : dPush <= 30 ? 0.3 : dPush <= 90 ? 0.15 : 0.05;
      const dNew = daysBetween(p.createdAt);
      const newS =
        dNew <= 7 ? 1 : dNew <= 14 ? 0.85 : dNew <= 30 ? 0.7 :
        dNew <= 60 ? 0.45 : dNew <= 180 ? 0.2 : 0.05;
      const score = Math.round(100 * (W_STAR * starS + W_ACT * actS + W_NEW * newS));
      const badges = [];
      if (dNew <= 30) badges.push('新');
      if (actS >= 0.85) badges.push('活跃');
      if (stars >= 300) badges.push('热门');
      return { score, badges };
    }

    const BADGE_CSS = [
      '.fr-tag-hl{background:rgba(120,180,255,.16);border-color:rgba(120,180,255,.42);color:#a9cdff;font-weight:600}',
    ].join('\n');

    const TAB_ID = 'dsh-daily-push';
    /** 左侧导航条目与主区域面板共用同一个 id。*/
    const PANEL_ID = 'daily-push';

    /* ───────────────────────── 小工具 ───────────────────────── */

    const DAY = 86400000;

    function daysBetween(iso, from) {
      if (!iso) return Infinity;
      const t = Date.parse(iso);
      if (Number.isNaN(t)) return Infinity;
      const base = typeof from === 'number' && from > 0 ? from : Date.now();
      return (base - t) / DAY;
    }

    /** 榜单里最新的一次 push 时间（毫秒）；用来判断数据是不是停更了。*/
    function dataNewest(plugins) {
      let mx = 0;
      for (const p of plugins) {
        const t = Date.parse(p.pushedAt || '');
        if (t > mx) mx = t;
      }
      return mx;
    }

    /** 数据停更超过 2 天时，“今日”改成“数据里最新那一批”，否则空窗会一直空。*/
    function todayRef(plugins) {
      const newest = dataNewest(plugins);
      if (!newest) return { newest: 0, ref: Date.now(), stale: Infinity };
      const stale = (Date.now() - newest) / DAY;
      return { newest: newest, ref: stale > 2 ? newest : Date.now(), stale: stale };
    }

    function mdText(ms) {
      if (!ms) return '—';
      const d = new Date(ms);
      return d.getMonth() + 1 + '/' + d.getDate();
    }

    function pubTime(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      const p = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }

    /** 「N 天前 / 昨天 / 今天」这种口语化的新鲜度。*/
    function agoText(iso) {
      const d = daysBetween(iso);
      if (!Number.isFinite(d)) return '';
      if (d < 1) return '今天有更新';
      if (d < 2) return '昨天有更新';
      if (d < 30) return Math.floor(d) + ' 天前有更新';
      if (d < 365) return Math.floor(d / 30) + ' 个月前有更新';
      return Math.floor(d / 365) + ' 年前有更新';
    }

    /** 把 GitHub 上常见的英文 markdown 描述收拾成能看的纯文本。*/
    function cleanText(raw) {
      if (!raw) return '';
      return String(raw)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')          // 图片
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')        // 链接只留文字
        .replace(/https?:\/\/\S+/g, ' ')                // 裸链接
        .replace(/<[^>]+>/g, ' ')                       // html 标签
        .replace(/[`*_>#]/g, '')                        // markdown 记号
        .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, ' ') // emoji
        .replace(/\s+/g, ' ')
        .trim();
    }

    function readSnapshot() {
      try {
        const raw = window.localStorage.getItem(SNAPSHOT_KEY);
        if (!raw) return null;
        const doc = JSON.parse(raw);
        if (!doc || typeof doc.stars !== 'object' || !doc.stars) return null;
        return doc;
      } catch {
        return null;
      }
    }

    /** 快照只留星数最高的 2500 个仓库：生态有 1.6 万个仓库，全存会撑到 0.6 MB 且天天变大。*/
    function writeSnapshot(stars) {
      try {
        const rows = Object.entries(stars || {})
          .sort((a, b) => (b[1] || 0) - (a[1] || 0))
          .slice(0, 2500);
        const trimmed = {};
        for (const [k, v] of rows) trimmed[k] = v;
        window.localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ at: new Date().toISOString(), stars: trimmed }));
      } catch {
        /* 站点数据被禁是正常情形，快照只是锦上添花 */
      }
    }

    /** 24MB 的名单每次开面板都重新下载+解析，光解析峰值就上百兆。
     *  模块级缓存 10 分钟：同一会话里反复开关面板不再重复付这笔账。 */
    const REG_TTL_MS = 10 * 60 * 1000;
    let registryCache = { at: 0, plugins: [], generatedAt: '' };
    async function loadRegistry() {
      if (registryCache.plugins.length && Date.now() - registryCache.at < REG_TTL_MS) return registryCache;
      const doc = await fetchJson(REGISTRY_URL, { cache: 'no-store' });
      if (!doc || !Array.isArray(doc.plugins)) throw new Error('榜单数据结构异常');
      registryCache = {
        at: Date.now(),
        plugins: trimRegistry(doc.plugins),
        generatedAt: (doc.meta && doc.meta.generatedAt) || '',
      };
      return registryCache;
    }

    async function fetchJson(url, init) {
      const res = await fetch(url, init);
      if (!res.ok) throw new Error(String(url) + ' · HTTP ' + res.status);
      return res.json();
    }

    /* ───────────────────────── 中文介绍生成 ─────────────────────────
       没有接模型，所以介绍是从仓库自带的英文描述 + 名字里读出来的：
       先按关键词判定它属于哪一类、能干什么，再用中文模板组装成一句话。
       判定不出来就老实写"用途待确认"，不编造。
                      */

    /** 领域规则：先匹配到的算主领域，后面的算辅助标签。*/
    const DOMAINS = [
      {
        key: 'vision',
        re: /(vision|视觉|识图|看图|eyes|ocr|多模态|multimodal|grounding|image understanding)/,
        label: '视觉识图',
        what: '让模型能看图：识图、读图、图片问答这一类',
      },
      {
        key: 'market',
        re: /(market|市场|商店|marketplace|store|榜单|推荐|discover)/,
        label: '插件市场',
        what: '找插件的地方：浏览、搜索、推荐、一键装',
      },
      {
        key: 'launcher',
        re: /(launcher|启动器|installer|安装器|updater|更新器|版本管理)/,
        label: '启动安装',
        what: '管安装、启动、升级这类装机和维护的活',
      },
      {
        key: 'image',
        re: /(image|img|文生图|绘图|draw|diffusion|comfy|seedream|midjourney|gpt-image|seededit|photo|海报|插画)/,
        label: '图像生成',
        what: '把文生图、图生图这类出图能力接进对话',
      },
      {
        key: 'video',
        re: /(video|t2v|i2v|视频|movie|clip|animate)/,
        label: '视频生成',
        what: '做文生视频、图生视频，或视频剪辑与增强',
      },
      {
        key: 'audio',
        re: /(speech|tts|voice|语音|audio|sound|music|音频|asr|whisper|朗读)/,
        label: '语音音频',
        what: '语音合成、语音识别或者音乐、音效相关',
      },
      {
        key: 'memory',
        re: /(memory|remember|记忆|recall|长期记忆)/,
        label: '记忆管理',
        what: '给会话做长期记忆，让模型记住以前聊过的事',
      },
      {
        key: 'agent',
        re: /(agent|智能体|subagent|自动|autonomous|loop|orchestrat)/,
        label: '智能体',
        what: '多智能体编排、自动化任务链一类的能力',
      },
      {
        key: 'mcp',
        re: /(mcp|gateway|网关|proxy|protocol|tool server)/,
        label: 'MCP 生态',
        what: '把外部工具、MCP 服务接到 DSH 里',
      },
      {
        key: 'ui',
        re: /(sidebar|侧边栏|ui|界面|layout|布局|theme|主题|皮肤|skin|wallpaper|壁纸|desktop|icon|图标)/,
        label: '界面美化',
        what: '改界面长相：侧边栏、主题、壁纸、图标这类',
      },
      {
        key: 'translate',
        re: /(translate|翻译|i18n|locali[sz]ation|语言)/,
        label: '翻译语言',
        what: '翻译、多语言界面或者文案本地化',
      },
      {
        key: 'note',
        re: /(note|笔记|notion|obsidian|markdown|文档|doc|wiki|知识)/,
        label: '笔记文档',
        what: '记笔记、管文档、整理知识库',
      },
      {
        key: 'task',
        re: /(todo|task|任务|kanban|看板|calendar|日历|日程|reminder|提醒)/,
        label: '任务日程',
        what: '待办、看板、日程提醒这类效率工具',
      },
      {
        key: 'search',
        re: /(search|检索|rag|embedding|向量|知识库|index)/,
        label: '检索问答',
        what: '搜索、检索增强，或者把资料喂给模型问答',
      },
      {
        key: 'web',
        re: /(browser|浏览器|scrape|爬虫|爬取|crawl|rss|news|资讯|webfetch|网页抓取|http)/,
        label: '网页抓取',
        what: '抓网页、读资讯、取网络上的内容',
      },
      {
        key: 'data',
        re: /(sqlite|postgres|mysql|database|数据库|storage|存储|redis|excel|csv)/,
        label: '数据存储',
        what: '存取数据：数据库、表格、文件型存储',
      },
      {
        key: 'dev',
        re: /(git|commit|代码|code|dev|调试|debug|test|构建|build|lint|插件开发|plugin dev)/,
        label: '开发工具',
        what: '写代码、查问题、构建发布这类开发向的能力',
      },
      {
        key: 'model',
        re: /(llm|model|模型|deepseek|openai|claude|gemini|qwen|provider|router|路由|api key|接入)/,
        label: '模型接入',
        what: '接不同厂商的模型、换端点或者做模型路由',
      },
      {
        key: 'monitor',
        re: /(monitor|监控|metric|指标|log|日志|telemetry|status|诊断|token|用量)/,
        label: '监控用量',
        what: '看运行状态、日志、token 用量与成本',
      },
      {
        key: 'file',
        re: /(file|文件|pdf|word|excel|ppt|office|图片整理|压缩|解压|batch rename)/,
        label: '文件处理',
        what: '读写、转换、批量整理本地文件',
      },
      {
        key: 'push',
        re: /(notify|通知|推送|wechat|微信|qq|telegram|slack|discord|bot|邮件|email|sms)/,
        label: '消息推送',
        what: '把消息推到微信、Telegram、邮件这类渠道',
      },
      {
        key: 'game',
        re: /(game|游戏|godot|unity|像素|pixel art)/,
        label: '游戏开发',
        what: '做游戏、素材或者游戏内工具',
      },
      {
        key: 'security',
        re: /(security|安全|sandbox|沙箱|权限|permission|加密|密码|vault)/,
        label: '安全权限',
        what: '管权限、沙箱、密钥与安全策略',
      },
      {
        key: 'mobile',
        re: /(android|安卓|ios|手机|mobile|微信小程序)/,
        label: '移动端',
        what: '手机端、小程序相关的适配',
      },
      {
        key: 'schedule',
        re: /(cron|定时|schedul|定时任务|队列|queue)/,
        label: '定时任务',
        what: '定时跑任务、排队执行',
      },
      {
        key: 'prompt',
        re: /(prompt|提示词|指令|system prompt)/,
        label: '提示词',
        what: '管理提示词模板、系统指令',
      },
      {
        key: 'learn',
        re: /(tutorial|教程|课程|learn|入门|指南|guide|handbook|例子|example)/,
        label: '教程资料',
        what: '教你怎么用 DSH 的资料、教程或示例集合',
      },
      {
        key: 'office',
        re: /(meeting|会议|腾讯会议|飞书|lark|钉钉|zoom|office|邮件|mail|日程同步)/,
        label: '办公协作',
        what: '会议、日历、办公套件这类协作场景',
      },
      {
        key: 'config',
        re: /(skill|技能|preset|预设|setting|设置|配置|config|profile|参数)/,
        label: '配置管理',
        what: '管技能、预设、配置这类"改行为"的设置',
      },
      {
        key: 'platform',
        re: /(platform|平台|genai|modality|saas|商业化|billing|计费|支付)/,
        label: '平台服务',
        what: '一整套平台化的服务（账号、计费、分发这类）',
      },
      {
        key: 'clone',
        re: /(clone|克隆|复刻|仿站|replica|port of)/,
        label: '克隆复刻',
        what: '照某个现成网站/产品复刻一份出来',
      },
      {
        key: 'workflow',
        re: /(workflow|工作流|自动化|pipeline|编排)/,
        label: '工作台',
        what: '把多个步骤串成可复用的工作流',
      },
    ];

    /** 从英文描述里读出"能干什么"的关键细节，拼成中文短语。*/
    const FEATURES = [
      { re: /(comfyui|comfy)/, text: '跑 ComfyUI 工作流' },
      { re: /(one[- ]click|一键)/, text: '一键就能用' },
      { re: /(self[- ]host|自部署|docker|私有化)/, text: '可以自己部署' },
      { re: /(no[- ]code|零代码|无代码)/, text: '不用写代码' },
      { re: /(sidebar|侧边栏)/, text: '挂在侧边栏里' },
      { re: /(slash|command|\/命令)/, text: '用斜杠命令触发' },
      { re: /(tool|工具调用)/, text: '给模型当工具调用' },
      { re: /(batch|批量)/, text: '支持批量处理' },
      { re: /(realtime|实时|stream)/, text: '实时出结果' },
      { re: /(local|本地|offline|离线)/, text: '本地离线跑' },
      { re: /(export|导出|import|导入)/, text: '能导入导出' },
      { re: /(schedule|cron|定时)/, text: '支持定时执行' },
      { re: /(theme|主题|dark mode|深色)/, text: '可切主题配色' },
    ];

    /** 给一个仓库算中文介绍，返回 { label, extraLabels, intro }。*/
    /** 描述本身是不是以中文为主（不少仓库自带中文简介，那就不用再翻译）。*/
    function isMostlyChinese(text) {
      if (!text) return false;
      const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
      const latin = (text.match(/[A-Za-z]/g) || []).length;
      return cjk >= 8 && cjk * 2 >= latin;
    }

    /** 取中文描述里最能当"介绍"的一段：第一句，太长就截断。*/
    function firstChineseSentence(text) {
      const parts = String(text).split(/(?<=[。！？；!?;])/).map((s) => s.trim()).filter(Boolean);
      let out = '';
      for (const s of parts) {
        if (out && (out + s).length > 90) break;
        out += s;
        if (out.length >= 40) break;
      }
      out = out || String(text);
      if (out.length > 96) out = out.slice(0, 94).replace(/[，。、\s]+$/, '') + '…';
      if (!/[。！？…]$/.test(out)) out += '。';
      return out;
    }

    /** 描述开头如果是像样的中文句子，直接拿它当介绍；否则返回 null。*/
    function chineseLead(text) {
      if (!text) return null;
      const lead = firstChineseSentence(text);
      const cjk = (lead.match(/[\u4e00-\u9fff]/g) || []).length;
      return cjk >= 10 ? lead : null;
    }

    /** 给一个仓库算中文介绍，返回 { label, extraLabels, intro }。*/
    function zhIntro(p) {
      const name = String(p.fullName || '');
      const desc = cleanText(p.description);
      const hay = (name + ' ' + desc).toLowerCase();
      const matched = DOMAINS.filter((d) => d.re.test(hay));
      const main = matched[0];
      const extras = matched.slice(1, 3).map((d) => d.label);

      const lead = chineseLead(desc);
      let intro;
      if (lead && (isMostlyChinese(desc) || lead.length >= 14)) {
        // 自带中文简介：直接用仓库自己的说法，最准确。
        intro = lead;
      } else {
        const feats = [];
        for (const f of FEATURES) {
          if (f.re.test(hay) && feats.length < 3 && !feats.includes(f.text)) feats.push(f.text);
        }
        const parts = [main ? main.what : '用途还不明确，看名字和仓库再判断'];
        if (feats.length) parts.push(feats.join('、'));
        intro = parts.join('，') + '。';
      }

      // 尾巴只放事实：知名度档位 + 最近动静。
      const tail = [];
      const starN = p.stars || 0;
      if (starN >= 1000) tail.push('上千星');
      else if (starN >= 100) tail.push('百星级');
      else if (starN > 0) tail.push('刚起步');
      const ago = agoText(p.pushedAt);
      if (ago) tail.push(ago);
      if (tail.length) intro += '（' + tail.join(' · ') + '）';

      const label = main ? main.label : extras[0] || '工具';
      return { label, extraLabels: extras, intro };
    }

        /* ───────────────────────── 样式 ───────────────────────── */

    const CSS = `
.ddp-main {
  --ddp-line: var(--dsw-alias-border-l2, rgba(233,230,221,.16));
  --ddp-line-soft: var(--dsw-alias-border-l3, rgba(233,230,221,.08));
  --ddp-ink: var(--dsw-alias-label-primary, #e9e6dd);
  --ddp-dim: var(--dsw-alias-label-secondary, #b9b5ab);
  --ddp-faint: var(--dsw-alias-label-tertiary, #8a867d);
  --ddp-accent: var(--dsw-alias-brand-primary-new-color, #d3a85b);
  --ddp-serif: "Songti SC", "STSong", "SimSun", "Noto Serif SC", serif;
  --ddp-mono: "JetBrains Mono", "Cascadia Mono", Consolas, monospace;
  height:100%; box-sizing:border-box; overflow:auto;
  background:var(--dsw-alias-bg-base,#101116);
  color:var(--ddp-ink);
  font-size:13px; line-height:1.6;
}
.ddp-sheet { max-width:1060px; margin:0 auto; padding:24px 30px 56px; }
.ddp-sheet a { color:inherit; text-decoration:none; }
.ddp-sheet a:hover { text-decoration:underline; text-underline-offset:2px; }

/* ── 报头 ── */
.ddp-mast {
  display:flex; justify-content:space-between; align-items:flex-end; gap:20px;
  border-bottom:3px double var(--ddp-line); padding-bottom:10px;
}
.ddp-mast h1 {
  margin:0; font-family:var(--ddp-serif); font-size:30px; letter-spacing:.06em; font-weight:600;
}
.ddp-mast-sub { color:var(--ddp-dim); font-size:11.5px; margin-top:3px; }
.ddp-mast-tools { display:flex; gap:8px; align-items:center; padding-bottom:3px; }
.ddp-tool {
  border:1px solid var(--ddp-line); background:transparent; color:var(--ddp-dim);
  font-family:var(--ddp-mono); font-size:11px; letter-spacing:.08em; padding:6px 10px; cursor:pointer;
  text-transform:uppercase;
}
.ddp-tool:hover { color:var(--ddp-accent); border-color:var(--ddp-accent); }
.ddp-tool[disabled] { opacity:.45; cursor:default; }

/* ── 统计条 ── */
.ddp-stats {
  display:flex; gap:22px; flex-wrap:wrap; border-bottom:1px solid var(--ddp-line); padding:8px 0;
  font-size:11.5px; color:var(--ddp-dim); letter-spacing:.04em;
}
.ddp-stat b { color:var(--ddp-ink); font-family:var(--ddp-mono); font-weight:400; font-size:12px; }
.ddp-warn { color:var(--ddp-accent); }

/* ── 咨询条 ── */
.ddp-ask { display:flex; gap:8px; align-items:center; padding:10px 0; border-bottom:1px solid var(--ddp-line); }
.ddp-ask-k { font-family:var(--ddp-mono); font-size:10px; letter-spacing:.16em; color:var(--ddp-faint); text-transform:uppercase; }
.ddp-ask-in {
  flex:1; background:transparent; border:1px solid var(--ddp-line); color:var(--ddp-ink);
  font-size:12.5px; padding:7px 10px; outline:none; min-width:120px;
}
.ddp-ask-in:focus { border-color:var(--ddp-accent); }
.ddp-ask-in::placeholder { color:var(--ddp-faint); }
.ddp-ask-model { font-family:var(--ddp-mono); font-size:10.5px; color:var(--ddp-faint); }
.ddp-answer { border:1px solid var(--ddp-line); border-top:none; padding:12px 14px; margin:0 0 4px; background:rgba(255,255,255,.02); }
.ddp-answer-q { font-size:11.5px; color:var(--ddp-faint); margin-bottom:8px; }
.ddp-answer-a { font-size:13px; line-height:1.75; color:var(--ddp-ink); white-space:pre-wrap; }
.ddp-answer-err { color:#e07a5f; font-size:12px; }
.ddp-answer-f { display:flex; justify-content:space-between; margin-top:8px; font-family:var(--ddp-mono); font-size:10px; color:var(--ddp-faint); }
.ddp-delta { display:inline-block; width:6px; height:11px; background:var(--ddp-accent); margin-left:2px; vertical-align:-1px; animation:ddp-blink 1s step-end infinite; }
@keyframes ddp-blink { 50% { opacity:0 } }

/* ── 头条 ── */
.ddp-lead {
  display:grid; grid-template-columns:1fr 220px; gap:30px;
  padding:22px 0 20px; border-bottom:1px solid var(--ddp-line);
}
.ddp-kicker {
  font-family:var(--ddp-mono); font-size:10px; letter-spacing:.22em; color:var(--ddp-accent);
  text-transform:uppercase; margin-bottom:8px;
}
.ddp-lead-title { font-family:var(--ddp-serif); font-size:31px; line-height:1.15; margin:0 0 10px; font-weight:600; }
.ddp-lede { font-family:var(--ddp-serif); font-size:17px; line-height:1.7; color:var(--ddp-ink); margin:0 0 12px; }
.ddp-polish { font-family:var(--ddp-mono); font-size:10px; letter-spacing:.08em; color:var(--ddp-faint); border:1px solid var(--ddp-line); border-radius:2px; padding:1px 5px; margin-left:8px; vertical-align:middle; }
.ddp-points { list-style:none; margin:0 0 14px; padding:0; display:grid; gap:5px; }
.ddp-points li { position:relative; padding-left:15px; font-size:13px; color:var(--ddp-dim); line-height:1.65; }
.ddp-points li:before { content:""; position:absolute; left:2px; top:9px; width:6px; height:1px; background:var(--ddp-accent); }
.ddp-points b { color:var(--ddp-ink); font-weight:600; margin-right:6px; }
.ddp-cmd {
  display:flex; align-items:center; gap:10px; border:1px solid var(--ddp-line);
  padding:7px 10px; margin:0 0 14px; background:rgba(255,255,255,.02); flex-wrap:wrap;
}
.ddp-cmd-k { font-family:var(--ddp-mono); font-size:9.5px; letter-spacing:.16em; color:var(--ddp-faint); text-transform:uppercase; }
.ddp-cmd code { font-family:var(--ddp-mono); font-size:11.5px; color:#cfe3c8; word-break:break-all; flex:1; }
.ddp-acts { display:flex; gap:9px; flex-wrap:wrap; margin-bottom:12px; }
.ddp-btn {
  border:1px solid var(--ddp-line); background:transparent; color:var(--ddp-ink);
  font-size:12.5px; padding:7px 13px; cursor:pointer; letter-spacing:.02em;
}
.ddp-btn:hover { border-color:var(--ddp-accent); color:var(--ddp-accent); }
.ddp-btn-solid { background:var(--ddp-accent); border-color:var(--ddp-accent); color:#12141a; font-weight:600; }
.ddp-btn-solid:hover { color:#000; }
.ddp-same { font-size:11.5px; color:var(--ddp-faint); border-top:1px solid var(--ddp-line-soft); padding-top:9px; }
.ddp-same-k { font-family:var(--ddp-mono); font-size:9.5px; letter-spacing:.16em; text-transform:uppercase; margin-right:9px; }
.ddp-same a { color:var(--ddp-dim); }
.ddp-same a:hover { color:var(--ddp-accent); }
.ddp-same i { font-style:normal; margin:0 7px; color:var(--ddp-faint); opacity:.5; }

.ddp-facts { border-left:1px solid var(--ddp-line); padding-left:18px; }
.ddp-facts dl { margin:0; display:grid; grid-template-columns:auto 1fr; gap:8px 12px; align-items:baseline; }
.ddp-facts dt {
  font-family:var(--ddp-mono); font-size:10px; letter-spacing:.14em; color:var(--ddp-faint); text-transform:uppercase;
}
.ddp-facts dd { margin:0; font-size:13px; color:var(--ddp-ink); }
.ddp-facts .ddp-num { font-family:var(--ddp-mono); font-size:15px; }
.ddp-off { color:var(--ddp-faint); font-size:12px; }
.ddp-on { color:var(--ddp-accent); font-size:12px; }
.ddp-why { font-size:11.5px; color:var(--ddp-accent); line-height:1.5; }

/* ── 表格区块 ── */
.ddp-sect { padding-top:20px; }
.ddp-sect-head { display:flex; align-items:baseline; gap:12px; border-bottom:1px solid var(--ddp-line); padding-bottom:6px; }
.ddp-sect-head h3 { margin:0; font-family:var(--ddp-serif); font-size:16px; letter-spacing:.05em; font-weight:600; }
.ddp-hint { font-size:11px; color:var(--ddp-faint); margin-left:auto; }
.ddp-table { width:100%; border-collapse:collapse; font-size:13px; }
.ddp-table th {
  text-align:left; font-family:var(--ddp-mono); font-size:10px; letter-spacing:.14em; text-transform:uppercase;
  color:var(--ddp-faint); font-weight:400; padding:8px 10px 6px 0; border-bottom:1px solid var(--ddp-line);
}
.ddp-table td { padding:10px 10px 10px 0; border-bottom:1px solid var(--ddp-line-soft); vertical-align:baseline; }
.ddp-table tbody tr:hover { background:rgba(255,255,255,.025); }
.ddp-idx { color:var(--ddp-faint); font-family:var(--ddp-mono); width:28px; font-size:11px; }
.ddp-repo { width:25%; min-width:165px; }
.ddp-repo a { font-family:var(--ddp-serif); font-size:14.5px; color:var(--ddp-ink); }
.ddp-repo a:hover { color:var(--ddp-accent); }
.ddp-tags { margin-left:8px; display:inline-flex; gap:4px; flex-wrap:wrap; vertical-align:baseline; }
.ddp-tags i {
  font-style:normal; font-size:9.5px; letter-spacing:.06em; color:var(--ddp-faint);
  border:1px solid var(--ddp-line); padding:1px 5px; border-radius:2px;
}
.ddp-tags i.ddp-installed { color:var(--ddp-accent); border-color:var(--ddp-accent); }
.ddp-oneliner { color:var(--ddp-dim); font-size:12.5px; line-height:1.55; }
.ddp-lang, .ddp-upd { font-size:11px; color:var(--ddp-faint); white-space:nowrap; }
.ddp-upd { text-align:right; width:76px; }
.ddp-ops { text-align:right; white-space:nowrap; width:92px; }
.ddp-mini {
  border:1px solid var(--ddp-line); background:transparent; color:var(--ddp-dim);
  font-size:11px; padding:3px 7px; cursor:pointer; margin-left:4px;
}
.ddp-mini:hover { color:var(--ddp-accent); border-color:var(--ddp-accent); }

.ddp-empty { padding:14px 0 4px; color:var(--ddp-faint); font-size:12.5px; font-style:italic; }
.ddp-foot {
  margin-top:26px; border-top:3px double var(--ddp-line); padding-top:9px;
  display:flex; justify-content:space-between; font-family:var(--ddp-mono);
  font-size:10.5px; color:var(--ddp-faint);
}
.ddp-skel { display:grid; gap:8px; padding:20px 0; }
.ddp-skel i { display:block; height:12px; background:var(--ddp-line-soft); }
.ddp-fail { border:1px solid var(--ddp-line); border-left:3px solid #e07a5f; padding:10px 12px; margin:14px 0; font-size:12.5px; color:var(--ddp-dim); }

/* ── 版式 A：三栏看板的骨架（整页不滚，块内各管各的） ── */
.ddp-frame {
  --ddp-line: var(--dsw-alias-border-l2, rgba(233,230,221,.16));
  --ddp-line-soft: var(--dsw-alias-border-l3, rgba(233,230,221,.08));
  --ddp-ink: var(--dsw-alias-label-primary, #e9e6dd);
  --ddp-dim: var(--dsw-alias-label-secondary, #b9b5ab);
  --ddp-faint: var(--dsw-alias-label-tertiary, #8a867d);
  --ddp-accent: var(--dsw-alias-brand-primary-new-color, #d3a85b);
  --ddp-serif: "Songti SC", "STSong", "SimSun", "Noto Serif SC", serif;
  --ddp-mono: "JetBrains Mono", "Cascadia Mono", Consolas, monospace;
  height:100%; box-sizing:border-box; overflow:hidden;
  display:flex; flex-direction:column;
  background:rgba(9,10,14,.62); color:var(--ddp-ink);
  -webkit-backdrop-filter:blur(10px); backdrop-filter:blur(10px);
  font-size:13px; line-height:1.6;
}
.ddp-frame .ddp-mast { padding:16px 24px 8px; }
.ddp-frame .ddp-mast h1 { font-size:26px; }
.ddp-frame .ddp-stats { padding:6px 24px; }
.ddp-frame .ddp-ask { padding:8px 24px; }
.ddp-frame .ddp-mast,
.ddp-frame .ddp-stats,
.ddp-frame .ddp-ask { flex:0 0 auto; }
.ddp-frame-note {
  font-family:var(--ddp-mono); font-size:10px; letter-spacing:.08em; color:var(--ddp-faint);
  border:1px dashed var(--ddp-line); padding:3px 8px; margin-right:8px;
}
.ddp-grid {
  flex:1 1 auto; min-height:0; display:grid;
  grid-template-columns:1.05fr 1fr 1fr; gap:14px; padding:12px 24px 0;
}
.ddp-col {
  display:flex; flex-direction:column; min-height:0; overflow:hidden;
  border:1px solid var(--ddp-line-soft); background:rgba(12,13,18,.55); border-radius:3px;
}
.ddp-col-h {
  flex:0 0 auto; display:flex; align-items:baseline; gap:10px;
  padding:8px 12px 6px; border-bottom:1px solid var(--ddp-line);
}
.ddp-col-h h3 { margin:0; font-family:var(--ddp-serif); font-size:14.5px; letter-spacing:.05em; font-weight:600; }
.ddp-col-h span { margin-left:auto; font-size:10.5px; color:var(--ddp-faint); }
.ddp-col-b { flex:1 1 auto; min-height:0; overflow:auto; padding:6px 12px 8px; display:flex; flex-direction:column; }
.ddp-col-b::-webkit-scrollbar { width:6px; }
.ddp-col-b::-webkit-scrollbar-thumb { background:rgba(233,230,221,.14); border-radius:3px; }

/* 清单里的一行：序号 / 名字 + 一句话 + 标签 / 右侧星数与更新时间 */
.fr-row {
  flex:0 0 auto; display:grid; grid-template-columns:16px 1fr auto; gap:9px; align-items:start;
  padding:8px 0; border-bottom:1px solid var(--ddp-line-soft);
}
.fr-row:last-of-type { border-bottom:none; }
.fr-idx { font-family:var(--ddp-mono); font-size:10.5px; color:var(--ddp-accent); padding-top:1px; }
.fr-name { font-size:12.5px; font-weight:600; color:var(--ddp-ink); }
.fr-one {
  margin:2px 0 0; font-size:11.5px; line-height:1.55; color:var(--ddp-dim);
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}
.fr-tags { display:flex; flex-wrap:wrap; gap:4px; margin-top:4px; }
.fr-tag {
  font-family:var(--ddp-mono); font-size:9px; letter-spacing:.06em; color:var(--ddp-faint);
  border:1px solid var(--ddp-line-soft); padding:1px 5px; border-radius:2px;
}
.fr-side { text-align:right; white-space:nowrap; }
.fr-stars { font-family:var(--ddp-mono); font-size:11px; color:var(--ddp-accent); }
.fr-upd { font-family:var(--ddp-mono); font-size:9.5px; color:var(--ddp-faint); margin-top:3px; }
.fr-more {
  flex:0 0 auto; margin-top:auto; padding-top:8px; display:flex; justify-content:space-between;
  font-size:10.5px; color:var(--ddp-faint); border-top:1px solid var(--ddp-line-soft);
}

/* 头条块 */
.fr-kicker { font-family:var(--ddp-mono); font-size:9.5px; letter-spacing:.16em; color:var(--ddp-accent); text-transform:uppercase; }
.fr-title { margin:6px 0 0; font-family:var(--ddp-serif); font-size:19px; line-height:1.35; font-weight:600; }
.fr-lede { margin:7px 0 0; font-size:11.5px; line-height:1.6; color:var(--ddp-dim); }
.fr-points { margin:9px 0 0; padding:0; list-style:none; }
.fr-points li { position:relative; padding-left:12px; margin-top:3px; font-size:11.5px; line-height:1.5; color:var(--ddp-dim); }
.fr-points li::before { content:'·'; position:absolute; left:2px; color:var(--ddp-accent); }
.fr-facts {
  display:grid; grid-template-columns:1fr 1fr; gap:3px 10px; margin-top:9px;
  font-family:var(--ddp-mono); font-size:10.5px; color:var(--ddp-faint);
}
.fr-facts b { color:var(--ddp-dim); font-weight:400; }
.fr-cmd {
  margin-top:9px; padding:7px 9px; border:1px solid var(--ddp-line); background:rgba(0,0,0,.3);
  font-family:var(--ddp-mono); font-size:10.5px; color:#cfe3c8; word-break:break-all;
}
.fr-acts { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
.fr-btn { border:1px solid var(--ddp-line); background:transparent; color:var(--ddp-dim); font-size:11px; padding:3px 9px; }
.fr-btn.on { border-color:var(--ddp-accent); color:var(--ddp-accent); }
.fr-sub {
  flex:0 0 auto; margin-top:12px; padding-top:8px; border-top:1px solid var(--ddp-line);
  font-family:var(--ddp-mono); font-size:9.5px; letter-spacing:.14em; color:var(--ddp-faint); text-transform:uppercase;
}
.fr-list { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; }

/* ── 底座：空槽位（只有框，不放内容） ── */
.fr-slot {
  flex:0 0 auto; border:1px dashed var(--ddp-line); border-radius:2px;
  padding:6px 8px; background:rgba(255,255,255,.018);
}
.fr-slot.grow { flex:1 1 auto; min-height:0; }
.fr-slot-k {
  font-family:var(--ddp-mono); font-size:9px; letter-spacing:.14em; color:var(--ddp-faint);
  text-transform:uppercase; margin-bottom:4px;
}
.fr-slot-b { display:flex; flex-direction:column; gap:5px; }
.fr-slot-acts { display:flex; gap:6px; }
.fr-slot-tags { display:flex; gap:5px; }
.fr-factgrid { display:grid; grid-template-columns:1fr 1fr; gap:5px 10px; }

/* 占位线：只表示“这里有一行字” */
.fr-blank { display:block; width:100%; height:9px; background:rgba(233,230,221,.10); border-radius:1px; }
.fr-blank.dim { background:rgba(233,230,221,.055); }
.fr-blank.tall { height:15px; }

/* 清单行的空位 */
.fr-rowslot {
  flex:0 0 auto; display:grid; grid-template-columns:16px 1fr 52px; gap:9px; align-items:start;
  padding:6px 0; border-bottom:1px solid var(--ddp-line-soft);
}
.fr-rowslot:last-of-type { border-bottom:none; }
.fr-slot-main { display:flex; flex-direction:column; gap:4px; min-width:0; }
.fr-slot-side { display:flex; flex-direction:column; gap:5px; align-items:flex-end; }

/* 快讯空位（中间横条，9 位 = 3 × 3，每格两行） */
.fr-chipslot {
  display:flex; flex-direction:column; gap:3px; min-width:0;
  padding:4px 0; border-bottom:1px solid var(--ddp-line-soft);
}
.fr-chipslot:nth-last-child(-n+3) { border-bottom:none; }

/* ── 咨询：单独一块（输入 + 快捷问题 + 回答区，块内闭合） ── */
.fr-ask-b { gap:8px; }
.fr-ask-row { display:flex; gap:6px; align-items:center; flex:0 0 auto; }
.fr-ask-in { flex:1 1 auto; min-width:0; }
.fr-ask-ta { resize:vertical; min-height:46px; max-height:140px; line-height:1.55; font-family:inherit; }
.fr-ask-row { align-items:flex-end; }
.fr-ask-go { flex:0 0 auto; }
.fr-ask-qs { display:flex; flex-wrap:wrap; gap:5px; flex:0 0 auto; }
.fr-ask-q {
  font-size:10.5px; color:var(--ddp-faint); border:1px solid var(--ddp-line-soft);
  border-radius:2px; padding:2px 7px; letter-spacing:.02em;
}
.fr-ask-gap { height:2px; }
.fr-ask-b > .fr-slot.grow { flex:1 1 auto; min-height:0; overflow:hidden; }

/* 版式 B：顶部快讯横带 → 上排（头条 | 咨询）→ 下排（精选 | 新出现） */
.ddp-row { flex:1 1 0; min-height:0; display:grid; gap:12px; padding:12px 24px 0; }
.ddp-row-top { grid-template-columns:1.15fr 1fr; flex:1.12 1 0; }
.ddp-row-bot { grid-template-columns:1fr 1fr; }
.ddp-frame .ddp-wire { flex:0 0 112px; margin:12px 24px 0; }



/* A/B/C 切换 */
.fr-tabs { display:flex; gap:4px; margin-right:10px; }
.fr-tab {
  font-family:var(--ddp-mono); font-size:10px; letter-spacing:.1em; padding:2px 8px;
  border:1px solid var(--ddp-line); background:transparent; color:var(--ddp-faint); cursor:pointer; border-radius:2px;
}
.fr-tab.on { border-color:var(--ddp-accent); color:var(--ddp-accent); }

/* 版式主体容器 */
.ddp-body { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; }

/* B：两行两列 */
.ddp-grid-b {
  flex:1 1 auto; min-height:0; display:grid; gap:12px; padding:10px 20px 0;
  grid-template-columns:1.45fr 1fr; grid-template-rows:1.02fr 1fr;
}
.ddp-wire.inline { flex:1 1 auto; margin:0; min-height:0; }

/* C：分页卡 */
.ddp-c { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; padding:10px 20px 0; }
.fr-lead-strip {
  flex:0 0 auto; display:flex; align-items:baseline; gap:14px;
  padding:0 0 8px; border-bottom:1px solid var(--ddp-line-soft);
}
.fr-lead-strip b { font-family:var(--ddp-serif); font-size:15px; font-weight:600; }
.fr-lead-strip span { font-size:11.5px; color:var(--ddp-dim); }
.fr-lead-strip .fr-strip-meta { margin-left:auto; font-family:var(--ddp-mono); font-size:10.5px; color:var(--ddp-faint); }
.fr-tabs2 { flex:0 0 auto; display:flex; gap:2px; margin-top:8px; border-bottom:1px solid var(--ddp-line); }
.fr-tab2 {
  font-size:11.5px; padding:5px 13px; border:1px solid transparent; border-bottom:none;
  background:transparent; color:var(--ddp-faint); cursor:pointer; border-radius:2px 2px 0 0;
}
.fr-tab2.on { color:var(--ddp-ink); border-color:var(--ddp-line); background:rgba(12,13,18,.6); }
.ddp-c .ddp-col { flex:1 1 auto; min-height:0; margin-top:8px; }
.ddp-wire {
  flex:0 0 126px; margin:12px 20px 0; display:flex; flex-direction:column; min-height:0;
  border:1px solid var(--ddp-line-soft); background:rgba(12,13,18,.55); border-radius:3px;
}
.ddp-wire-b { flex:1 1 auto; min-height:0; overflow:hidden; padding:4px 12px 6px; display:grid; grid-template-columns:repeat(3,1fr); gap:0 18px; }
.fr-chip {
  display:grid; grid-template-columns:12px 1fr auto; gap:7px; align-items:baseline;
  padding:4px 0; border-bottom:1px solid var(--ddp-line-soft); font-size:10.5px; min-width:0;
}
.fr-chip b { font-family:var(--ddp-mono); font-weight:400; color:var(--ddp-accent); }
.fr-chip span { color:var(--ddp-dim); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.fr-chip em { font-style:normal; font-family:var(--ddp-mono); color:var(--ddp-faint); }
.ddp-frame .ddp-foot { flex:0 0 auto; margin:10px 24px 0; }

/* ── 骨架转真内容后补的零件 ── */
.fr-list { display:flex; flex-direction:column; min-height:0; }
.fr-row {
  flex:0 0 auto; display:grid; grid-template-columns:16px 1fr 58px; gap:9px; align-items:start;
  padding:6px 0; border-bottom:1px solid var(--ddp-line-soft);
}
.fr-row:last-of-type { border-bottom:none; }
.fr-chipslot { padding:0; border-bottom:none; }
.fr-chip { border-bottom:none; padding:2px 0; cursor:pointer; }
.fr-chip:hover span { color:var(--ddp-ink); }
.fr-name { cursor:pointer; }
.fr-name:hover { color:var(--ddp-accent); }
.fr-mini {
  margin-top:4px; border:1px solid var(--ddp-line-soft); background:transparent;
  color:var(--ddp-faint); font-size:9.5px; padding:1px 6px; border-radius:2px; cursor:pointer;
}
.fr-mini:hover { border-color:var(--ddp-accent); color:var(--ddp-accent); }
.fr-emptynote { font-size:11px; color:var(--ddp-faint); padding:6px 0; }
.fr-lead { display:flex; flex-direction:column; min-height:0; }
.fr-ans {
  font-size:11.5px; line-height:1.7; color:var(--ddp-ink);
  white-space:pre-wrap; word-break:break-word;
}
.fr-ans.err { color:#e2a08a; }
.fr-ans-meta { margin-top:6px; font-family:var(--ddp-mono); font-size:9.5px; color:var(--ddp-faint); }
.fr-ask-q { background:transparent; cursor:pointer; font-family:inherit; }
.fr-ask-q:hover { border-color:var(--ddp-accent); color:var(--ddp-accent); }
.fr-ask-q:disabled { opacity:.5; cursor:default; }
.fr-ask-b > .fr-slot.grow { overflow:auto; }
`;

    /* ───────────────────────── 中文摘要：缓存与裁剪 ─────────────────────────
       为什么要有缓存：每开一次面板都让模型润色十几条英文描述，既慢又费钱，还容易被限流。
       所以只缓存"面板上真正展示过"的条目，并且有明确上限：
         · 条数上限 INTRO_KEEP（按"最久没被用过"淘汰）→ 缓存不会随天数无限堆；
         · 键里带 pushedAt 校验 → 仓库更新了会重算，不会拿旧介绍糊弄；
         · 版本号进键名（:v1）→ 以后改 prompt 只抬版本号，老缓存整块作废；
         · localStorage 写满/被禁 → 清掉重来，退化成"每次都现算"，绝不报错。
       体量估算：面板每天最多十几条 × 每条约 0.4 KB → 上限 200 条时也就 ~80 KB。  */

    const INTRO_URL = '/api/daily-consult.intros';
    const INSTALLED_URL = '/api/daily-consult.installed';
    const ZH_URL = '/api/daily-consult.zh';
    const INTRO_KEY = 'dsh-daily-push:intro:v1';
    const INTRO_KEEP = 200;
    const INTRO_BATCH = 12;

    function readIntroCache() {
      try {
        const raw = window.localStorage.getItem(INTRO_KEY);
        if (!raw) return {};
        const obj = JSON.parse(raw);
        return obj && typeof obj === 'object' ? obj : {};
      } catch {
        return {};
      }
    }

    /** 流式回介绍时一条一条来，每条都整表 JSON.stringify 写 localStorage 太贵
     *  （一次批量 12 条 = 12 次全量序列化）。合并成 600ms 一次。 */
    let introWriteTimer = 0;
    function writeIntroCacheSoon(cache) {
      try {
        clearTimeout(introWriteTimer);
      } catch {
        /* 没有定时器也能继续 */
      }
      introWriteTimer = setTimeout(() => {
        writeIntroCache(cache);
      }, 600);
    }

    function writeIntroCache(cache) {
      try {
        const keys = Object.keys(cache);
        if (keys.length > INTRO_KEEP) {
          keys.sort((a, b) => (cache[a].at || 0) - (cache[b].at || 0));
          for (const k of keys.slice(0, keys.length - INTRO_KEEP)) delete cache[k];
        }
        window.localStorage.setItem(INTRO_KEY, JSON.stringify(cache));
      } catch {
        try {
          window.localStorage.removeItem(INTRO_KEY);
        } catch {
          /* 禁用站点数据：只是没缓存，不影响展示 */
        }
      }
    }

    /** 缓存命中条件：条目本身没变（pushedAt 相同）。*/
    function cachedIntro(cache, p) {
      if (!p || !p.fullName) return null;
      const rec = cache[p.fullName];
      if (!rec || !rec.one) return null;
      if (p.pushedAt && rec.up && rec.up !== p.pushedAt) return null;
      return rec;
    }

    /**
     * 读润色流（NDJSON：一行一条 {"t":"item","name":…,"one":…}）。
     * 每收到一条就回调一次，所以表格是一行一行亮起来的，不是等全部算完才出现。
     * 老格式（一次返回 JSON 数组）也兼容：拿不到 body 流就整体解析。
     */
    async function readIntroStream(res, onItem) {
      const type = res.headers && res.headers.get ? String(res.headers.get('content-type') || '') : '';
      if (type.indexOf('json') >= 0 && type.indexOf('ndjson') < 0) {
        const doc = await res.json();
        const rows = doc && Array.isArray(doc.data) ? doc.data : [];
        for (const row of rows) if (row && row.name && row.one) onItem(row);
        return;
      }
      if (!res.body || typeof res.body.getReader !== 'function') {
        const doc = await res.json();
        for (const row of (doc && doc.data) || []) if (row && row.name && row.one) onItem(row);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const eat = (line) => {
        const s = line.trim();
        if (!s) return;
        let msg;
        try {
          msg = JSON.parse(s);
        } catch {
          return;
        }
        if (msg && msg.t === 'item' && msg.name && msg.one) onItem(msg);
      };
      for (;;) {
        const step = await reader.read();
        if (step.done) break;
        buf += decoder.decode(step.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          eat(line);
        }
      }
      eat(buf);
    }

    /* ───────────────────────── 计算 ───────────────────────── */

    function pickNew(plugins) {
      return plugins
        .filter((p) => !p.excluded && daysBetween(p.createdAt) <= NEW_WINDOW_DAYS)
        .sort((a, b) => (b.stars || 0) - (a.stars || 0))
        .slice(0, 6);
    }

    function pickToday(plugins, refMs) {
      const base = typeof refMs === 'number' && refMs > 0 ? refMs : Date.now();
      const fresh = plugins.filter((p) => !p.excluded && daysBetween(p.pushedAt, base) <= 2);
      const pool = fresh.length ? fresh : plugins.filter((p) => !p.excluded && daysBetween(p.pushedAt, base) <= FRESH_WINDOW_DAYS);
      return pool.sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 6);
    }

    function pickRising(plugins, prevStars) {
      if (!prevStars) return [];
      const rows = [];
      for (const p of plugins) {
        if (p.excluded) continue;
        const before = prevStars[p.fullName];
        if (typeof before !== 'number') continue;
        const delta = (p.stars || 0) - before;
        if (delta > 0) rows.push({ plugin: p, delta });
      }
      rows.sort((a, b) => b.delta - a.delta);
      return rows.slice(0, 6);
    }

    function starsMap(plugins) {
      const out = {};
      for (const p of plugins) if (p.fullName) out[p.fullName] = p.stars || 0;
      return out;
    }

    /** registry.json 有 1.6 万条、24MB：整份留在 state 里会把面板内存顶到 GB 级。
     *  只保留榜单与候选匹配用得到的字段，description 截断——界面看不出差别，内存降一个数量级。 */
    const REG_DESC_MAX = 300;
    function trimRegistry(plugins) {
      const out = [];
      for (const p of plugins || []) {
        if (!p || !p.fullName) continue;
        out.push({
          fullName: p.fullName,
          url: p.url || '',
          description: typeof p.description === 'string' ? p.description.slice(0, REG_DESC_MAX) : '',
          stars: p.stars || 0,
          pushedAt: p.pushedAt || '',
          createdAt: p.createdAt || '',
          topics: Array.isArray(p.topics) ? p.topics.slice(0, 8) : [],
          language: p.language || '',
          archived: !!p.archived,
          fork: !!p.fork,
        });
      }
      return out;
    }

    /** 3700 → 3.7k，报纸上数字要短。*/
    function fmtStars(n) {
      const v = n || 0;
      if (v >= 10000) return Math.round(v / 1000) + 'k';
      if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
      return String(v);
    }

    /* ───────────────────────── 小组件 ───────────────────────── */

    /** 安装命令。
     *  `git clone` 只是把代码抄到本地，DSH 并不认识它——真正装上要的是 `dsh plugin add`：
     *  npm 上的包直接给包名；只有 GitHub 仓库的给 `git+https://…`（pnpm 认这种依赖）。 */
    function installCmd(p) {
      if (!p) return 'dsh plugin add ';
      if (p.source === 'npm' || p.source === 'both' || (p.name && !String(p.fullName || '').includes('/'))) {
        return 'dsh plugin add ' + String(p.name || p.fullName || '');
      }
      return 'dsh plugin add git+https://github.com/' + String(p.fullName || '');
    }

    function repoUrl(p) {
      const url = p && p.url ? String(p.url) : '';
      if (/^https?:\/\//i.test(url)) return url;
      return 'https://github.com/' + String((p && p.fullName) || '');
    }

    /** 明显不是仓库名/用户的词，避免把 https://github.com/... 里的片段当成 owner/repo。*/
    const SLUG_STOP = { http: 1, https: 1, www: 1, github: 1, com: 1, io: 1, org: 1, net: 1, dev: 1, zip: 1, api: 1, raw: 1, git: 1 };

    /** 从一段文字里扫出 owner/repo（URL 内部不算，避免误伤）。 */
    function scanSlugs(text) {
      const str = String(text || '');
      const out = [];
      const re = /(^|[^\w./@-])([A-Za-z0-9][\w.-]*)\/([A-Za-z0-9][\w.-]*)/g;
      let m;
      while ((m = re.exec(str))) {
        const pre = m[1] || '';
        const a = m[2];
        const b = m[3];
        if (SLUG_STOP[a.toLowerCase()] || SLUG_STOP[b.toLowerCase()]) continue;
        if (!/[A-Za-z]/.test(a) || !/[A-Za-z]/.test(b)) continue;
        if (a.length < 2 || b.length < 2) continue;
        const start = m.index + pre.length;
        out.push({ slug: a + '/' + b, start: start, end: start + a.length + 1 + b.length });
      }
      return out;
    }

    /** 答完后列出参考仓库：先放锁定的那个，再按正文里出现顺序去重。*/
    function collectRefs(text, resolved) {
      const out = [];
      const seen = {};
      const push = (slug) => {
        const k = String(slug || '').toLowerCase();
        if (!k || seen[k]) return;
        seen[k] = 1;
        out.push(slug);
      };
      if (resolved) push(resolved);
      String(text || '').split(/(https?:\/\/[^\s)）】,，;；]+)/g).forEach((seg) => {
        if (/^https?:\/\//i.test(seg)) {
          const m = seg.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)/i);
          if (m) push(m[1].replace(/\.git$/i, ''));
          return;
        }
        scanSlugs(seg).forEach((x) => push(x.slug));
      });
      return out.slice(0, 6);
    }

    /** 正文里把 owner/repo 变成 GitHub 链接，其余原样保留。*/
    function linkifyText(text) {
      const str = String(text || '');
      const nodes = [];
      let key = 0;
      str.split(/(https?:\/\/[^\s)）】,，;；]+)/g).forEach((seg) => {
        if (!seg) return;
        if (/^https?:\/\//i.test(seg)) {
          const m = seg.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)/i);
          nodes.push(
            h(
              'a',
              { key: key++, className: 'fr-a', href: seg, target: '_blank', rel: 'noreferrer' },
              m ? m[1].replace(/\.git$/i, '') : seg,
            ),
          );
          return;
        }
        let last = 0;
        scanSlugs(seg).forEach((x) => {
          if (x.start > last) nodes.push(seg.slice(last, x.start));
          nodes.push(
            h(
              'a',
              {
                key: key++,
                className: 'fr-a',
                href: 'https://github.com/' + x.slug,
                target: '_blank',
                rel: 'noreferrer',
              },
              x.slug,
            ),
          );
          last = x.end;
        });
        if (last < seg.length) nodes.push(seg.slice(last));
      });
      return nodes.length ? nodes : str;
    }

    /** 参考条里的一枚仓库：名字可点、能复制安装命令、能下 ZIP。*/
    function RefChip(props) {
      const name = String(props.name || '');
      const url = 'https://github.com/' + name;
      const install = 'dsh plugin add git+https://github.com/' + name;
      const [done, setDone] = useState('');
      const onCopy = () => {
        copyText(install);
        setDone('1');
        setTimeout(() => setDone(''), 1200);
      };
      const [watching, setWatching] = useState(props.watched ? 'on' : '');
      const onWatch = () => {
        if (watching === 'on' || watching === 'busy') return;
        setWatching('busy');
        fetch('/api/daily-consult.watch.edit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'add', repo: name }),
        })
          .then((r) => r.json())
          .then((j) => setWatching(j && j.ok ? 'on' : 'err'))
          .catch(() => setWatching('err'));
      };
      return h(
        'span',
        { className: 'fr-ref' },
        h('a', { className: 'fr-ref-n', href: url, target: '_blank', rel: 'noreferrer', title: url }, name),
        h('button', { className: 'fr-ref-b', onClick: onCopy, title: install }, done ? '已复制' : '安装'),
        h(
          'button',
          {
            className: 'fr-ref-b' + (watching === 'on' ? ' fr-ref-on' : ''),
            onClick: onWatch,
            title: watching === 'on' ? '已在「我关注的」里' : '加入「我关注的」，之后有更新会提醒',
            disabled: watching === 'on' || watching === 'busy',
          },
          watching === 'on' ? '已关注' : watching === 'busy' ? '…' : watching === 'err' ? '重试' : '☆关注',
        ),
        h(
          'a',
          {
            className: 'fr-ref-b',
            href: url + '/archive/HEAD.zip',
            target: '_blank',
            rel: 'noreferrer',
            title: '下载源码 ZIP',
          },
          'ZIP',
        ),
      );
    }

    function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        /* 落到下面的兜底 */
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch {
        return false;
      }
    }

    /** 仓库名旁边的分类标签 + 已装标记。*/
    function Tags(props) {
      const p = props.plugin;
      const zh = zhIntro(p);
      const labels = [zh.label].concat(zh.extraLabels || []).filter(Boolean).slice(0, 2);
      return h(
        'span',
        { className: 'ddp-tags' },
        props.installed === true ? h('i', { className: 'ddp-installed' }, '已装') : null,
        labels.map((t) => h('i', { key: t }, t)),
      );
    }

    /** 「6 天前」这种短的更新时间，表格里不占地方。*/
    function agoShort(iso) {
      if (!iso) return '—';
      const d = daysBetween(iso);
      if (!Number.isFinite(d)) return '—';
      if (d < 1) return '今天';
      if (d < 30) return Math.round(d) + ' 天前';
      if (d < 365) return Math.round(d / 30) + ' 个月前';
      return Math.round(d / 365) + ' 年前';
    }

    function Masthead(props) {
      return h(
        'header',
        { className: 'ddp-mast' },
        h(
          'div',
          null,
          h('h1', null, '每日推送'),
          h(
            'div',
            { className: 'ddp-mast-sub' },
            props.registry ? '收录 ' + props.registry.total + ' 个仓库 · 榜单 ' + pubTime(props.registry.meta.generatedAt) : '正在取榜单…',
            ' · ',
            props.dateText,
          ),
        ),
        h(
          'div',
          { className: 'ddp-mast-tools' },
          h('button', { className: 'ddp-tool', onClick: props.onRefresh, disabled: props.loading }, props.loading ? '刷新中' : '刷新'),
        ),
      );
    }

    function StatBar(props) {
      return h(
        'div',
        { className: 'ddp-stats' },
        h('span', { className: 'ddp-stat' }, '今日精选', h('b', null, String(props.today))),
        h('span', { className: 'ddp-stat' }, '新出现', h('b', null, String(props.fresh))),
        h('span', { className: 'ddp-stat' }, '涨得最快', h('b', null, String(props.rising))),
        props.stale > 3 ? h('span', { className: 'ddp-stat ddp-warn' }, '榜单已', h('b', null, String(Math.round(props.stale))), ' 天未更新') : null,
      );
    }

    /** 咨询条：问一句，答在条下面，收起来就干净了。*/
    function AskStrip(props) {
      const a = props.answer;
      return h(
        'div',
        null,
        h(
          'div',
          { className: 'ddp-ask' },
          h('span', { className: 'ddp-ask-k' }, '咨询'),
          h('input', {
            className: 'ddp-ask-in',
            value: props.value,
            placeholder: '贴个插件名 / 仓库链接，问它值不值得装…',
            onChange: (e) => props.onChange(e.target.value),
            onKeyDown: (e) => {
              if (e.key === 'Enter') props.onSend();
            },
          }),
          h('button', { className: 'ddp-btn ddp-btn-solid', onClick: props.onSend, disabled: props.running }, props.running ? '回答中' : '问'),
          props.model ? h('span', { className: 'ddp-ask-model' }, props.model.replace(/^.*\//, '')) : null,
        ),
        a
          ? h(
              'div',
              { className: 'ddp-answer' },
              h('div', { className: 'ddp-answer-q' }, '问：' + a.q),
              a.error
                ? h('div', { className: 'ddp-answer-err' }, '没问成：' + a.error)
                : h(
                    'div',
                    { className: 'ddp-answer-a' },
                    a.text,
                    a.running ? h('span', { className: 'ddp-delta' }) : null,
                  ),
              h(
                'div',
                { className: 'ddp-answer-f' },
                h('span', null, (a.meta || '') + (a.totalMs ? ' · ' + a.totalMs + 'ms' : '')),
                h('button', { className: 'ddp-mini', onClick: props.onClear }, '收起'),
              ),
            )
          : null,
      );
    }

    function LeadBox(props) {
      const p = props.plugin;
      const zh = props.zh;
      const cmd = installCmd(p);
      return h(
        'section',
        { className: 'ddp-lead' },
        h(
          'div',
          null,
          h('div', { className: 'ddp-kicker' }, '今日精选 · 头条'),
          h('h2', { className: 'ddp-lead-title' }, p.fullName),
          h(
            'p',
            { className: 'ddp-lede' },
            zh && zh.one ? zh.one : '正在生成介绍…',
            zh && zh.rule ? h('span', { className: 'ddp-polish' }, '润色中…') : null,
          ),
          h(
            'ul',
            { className: 'ddp-points' },
            zh && zh.a ? h('li', { key: 'a' }, h('b', null, '能做什么'), zh.a) : null,
            zh && zh.b ? h('li', { key: 'b' }, h('b', null, '注意什么'), zh.b) : null,
            props.why ? h('li', { key: 'why' }, h('b', null, '为什么是它'), props.why) : null,
          ),
          h(
            'div',
            { className: 'ddp-cmd' },
            h('span', { className: 'ddp-cmd-k' }, '安装'),
            h('code', null, cmd),
          ),
          h(
            'div',
            { className: 'ddp-acts' },
            h('button', { className: 'ddp-btn ddp-btn-solid', onClick: () => window.open(repoUrl(p), '_blank', 'noopener') }, '打开仓库'),
            h('button', { className: 'ddp-btn', onClick: () => copyText(cmd) }, '复制安装命令'),
            h('button', { className: 'ddp-btn', onClick: () => props.onAsk('「' + p.fullName + '」这个插件值不值得装？能干什么、有什么坑？') }, '问一下'),
          ),
        ),
        h(
          'aside',
          { className: 'ddp-facts' },
          h(
            'dl',
            null,
            h('dt', null, '排名'),
            h('dd', { className: 'ddp-num' }, props.rank ? '★ ' + props.rank + ' 位' : '—'),
            h('dt', null, '星标'),
            h('dd', { className: 'ddp-num' }, fmtStars(p.stars)),
            h('dt', null, '语言'),
            h('dd', null, p.language || '—'),
            h('dt', null, '许可'),
            h('dd', null, p.license || '—'),
            h('dt', null, '装了吗'),
            h(
              'dd',
              { className: props.installed === true ? 'ddp-on' : props.installed === false ? 'ddp-off' : 'ddp-off' },
              props.installed === true ? '本机已装' : props.installed === false ? '未装' : '—',
            ),
            h('dt', null, '更新'),
            h('dd', null, agoShort(p.pushedAt)),
          ),
        ),
      );
    }

    function Row(props) {
      const p = props.plugin;
      return h(
        'tr',
        null,
        h('td', { className: 'ddp-idx' }, String(props.index + 1)),
        h(
          'td',
          { className: 'ddp-repo' },
          h('a', { href: repoUrl(p), target: '_blank', rel: 'noopener noreferrer' }, p.fullName),
          h(Tags, { plugin: p, installed: props.installed }),
        ),
        h('td', { className: 'ddp-oneliner' }, props.one ? props.one : '—'),
        h('td', { className: 'ddp-lang' }, p.language || '—'),
        h('td', { className: 'ddp-upd' }, props.delta ? '+' + props.delta : agoShort(p.pushedAt)),
        h(
          'td',
          { className: 'ddp-ops' },
          h('button', { className: 'ddp-mini', onClick: () => copyText(installCmd(p)) }, '复制'),
          h('button', { className: 'ddp-mini', onClick: () => props.onAsk('「' + p.fullName + '」这个插件值不值得装？') }, '问一下'),
        ),
      );
    }

    function TableSect(props) {
      return h(
        'section',
        { className: 'ddp-sect' },
        h(
          'div',
          { className: 'ddp-sect-head' },
          h('h3', null, props.title),
          h('span', { className: 'ddp-hint' }, props.hint),
        ),
        props.rows && props.rows.length
          ? h(
              'table',
              { className: 'ddp-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, '#'),
                  h('th', null, '仓库'),
                  h('th', null, '一句话'),
                  h('th', null, '语言'),
                  h('th', { className: 'ddp-upd' }, props.deltaHead || '更新'),
                  h('th', { className: 'ddp-ops' }, '操作'),
                ),
              ),
              h('tbody', null, props.rows),
            )
          : h('div', { className: 'ddp-empty' }, props.empty),
      );
    }

    function DailyPushTab() {
      const [registry, setRegistry] = useState(null);
      const [github, setGithub] = useState(null);
      const [error, setError] = useState(null);
      const [loading, setLoading] = useState(true);
      const [prevStars, setPrevStars] = useState(() => (readSnapshot() || {}).stars || null);

      // 咨询条
      const [q, setQ] = useState('');
      const [answer, setAnswer] = useState(null);
      const [askModel, setAskModel] = useState('');

      // 中文摘要与"已装"标记
      const [introCache, setIntroCache] = useState(() => readIntroCache());
      const introRef = useRef(null);
      if (introRef.current === null) introRef.current = introCache;
      const [tried, setTried] = useState({});
      const [installed, setInstalled] = useState(null);
      const inflightSet = useRef({});

      const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        let doc = null;
        try {
          const reg = await loadRegistry();
          if (!reg || !reg.plugins.length) throw new Error('榜单数据结构异常');
          doc = { plugins: reg.plugins };
          setRegistry({ plugins: reg.plugins, meta: { generatedAt: reg.generatedAt } });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        let items = null;
        try {
          const gh = await fetchJson(GITHUB_SEARCH_URL, { headers: { accept: 'application/vnd.github+json' } });
          items = Array.isArray(gh.items) ? gh.items : [];
        } catch {
          items = null; // 没网 / 限流：这一栏直接不显示
        }
        setGithub(items);
        if (doc || items) {
          const current = doc ? starsMap(doc.plugins) : {};
          if (items) for (const r of items) current[r.full_name] = r.stargazers_count;
          setPrevStars((readSnapshot() || {}).stars || null);
          writeSnapshot(current);
        }
        setLoading(false);
      }, []);

      /** 问一句：走宿主同源端点，流式收；不建会话、不进侧边栏。*/
      const send = useCallback(async () => {
        const question = q.trim();
        if (!question) return;
        if (answer && answer.running) return;
        setAnswer({ q: question, text: '', meta: '', error: null, running: true, totalMs: 0 });
        const t0 = Date.now();
        let acc = '';
        try {
          const res = await fetch(CONSULT_ASK_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ question }),
          });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          if (!res.body) throw new Error('浏览器没有 response.body，无法流式读取');
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            buf += decoder.decode(step.value, { stream: true });
            let nl = buf.indexOf('\n');
            while (nl >= 0) {
              const line = buf.slice(0, nl);
              buf = buf.slice(nl + 1);
              nl = buf.indexOf('\n');
              if (!line.trim()) continue;
              let msg = null;
              try {
                msg = JSON.parse(line);
              } catch {
                continue;
              }
              if (msg.t === 'delta') {
                acc += msg.text;
                setAnswer((s) => (s ? Object.assign({}, s, { text: acc }) : s));
              } else if (msg.t === 'meta') {
                setAnswer((s) => (s ? Object.assign({}, s, { meta: msg.provider + ' / ' + msg.model }) : s));
              } else if (msg.t === 'error') {
                setAnswer((s) => (s ? Object.assign({}, s, { error: msg.message }) : s));
              }
            }
          }
          if (!acc) {
            setAnswer((s) => (s ? Object.assign({}, s, { error: s.error || '模型没有返回任何文字（宿主日志里有原因）' }) : s));
          }
          setAnswer((s) => (s ? Object.assign({}, s, { running: false, totalMs: Date.now() - t0 }) : s));
        } catch (err) {
          setAnswer((s) =>
            s ? Object.assign({}, s, { running: false, error: (err && err.message) || String(err) }) : s,
          );
        }
      }, [q, answer]);

      useEffect(() => {
        load();
      }, [load]);

      // 默认模型（显示用，拿不到就空着）
      useEffect(() => {
        let alive = true;
        fetch(CONSULT_HEALTH_URL, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!alive || !j || !j.defaultSelection) return;
            const d = j.defaultSelection;
            setAskModel(d.provider + ' / ' + d.model);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, []);

      // 本机已装清单（一次就够；拿不到就全部显示「—」）
      useEffect(() => {
        let alive = true;
        fetch(INSTALLED_URL, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!alive || !j || !j.ok || !Array.isArray(j.names)) return;
            setInstalled(j.names);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, []);

      useEffect(() => {
        ensureDdpCss();
      }, []);

      // GitHub 搜索结果转成和榜单同形的对象。
      const ghFresh = useMemo(
        () =>
          (github || [])
            .filter((r) => daysBetween(r.created_at) <= NEW_WINDOW_DAYS)
            .slice(0, 5)
            .map((r) => ({
              fullName: r.full_name,
              url: r.html_url,
              description: r.description || '',
              stars: r.stargazers_count,
              pushedAt: r.pushed_at,
              createdAt: r.created_at,
            })),
        [github],
      );

      const view = useMemo(() => {
        const plugins = registry ? registry.plugins : [];
        const tr = todayRef(plugins);
        const today = pickToday(plugins, tr.ref);
        const fresh = pickNew(plugins);
        const rising = pickRising([...plugins, ...ghFresh], prevStars);
        const lead = today.length ? today[0] : fresh.length ? fresh[0] : null;
        return { today, fresh, rising, lead, newest: tr.newest, staleDays: tr.stale };
      }, [registry, prevStars, ghFresh]);

      const isInstalled = (p) => {
        if (!installed) return null;
        const name = String(p.fullName || '');
        const short = name.split('/')[1] || name;
        for (const n of installed) {
          if (!n) continue;
          if (n === name || n === short || n.endsWith('/' + short)) return true;
        }
        return false;
      };

      // 规则生成的介绍第一帧就能显示（rule:true 表示还没被模型润色）。
      // 模型润色版回来后就地替换，页面永远不会有"介绍生成中"的空窗期。
      const introOf = (p) => {
        const hit = cachedIntro(introCache, p);
        if (hit) return hit;
        const zh = zhIntro(p);
        return { one: zh.intro, a: '', b: '', rule: true };
      };

      // 批量润色：一次 12 条，多批并发；服务端边生成边回，回一条就刷新一行。
      useEffect(() => {
        if (!view.lead) return;
        const wanted = [];
        const push = (p) => {
          if (p && p.fullName && !wanted.some((w) => w.fullName === p.fullName)) wanted.push(p);
        };
        push(view.lead);
        view.today.forEach(push);
        view.fresh.forEach(push);
        view.rising.forEach((r) => push(r.plugin));
        const missing = wanted.filter(
          (p) => !cachedIntro(introCache, p) && !tried[p.fullName] && !inflightSet.current[p.fullName],
        );
        if (!missing.length) return;

        const batches = [];
        for (let i = 0; i < missing.length; i += INTRO_BATCH) batches.push(missing.slice(i, i + INTRO_BATCH));

        batches.forEach((batch) => {
          for (const p of batch) inflightSet.current[p.fullName] = true;
          fetch(INTRO_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              items: batch.map((p) => ({
                name: p.fullName,
                desc: cleanText(p.description || '').slice(0, 420),
                topics: (p.topics || []).slice(0, 6),
                stars: p.stars || 0,
                lang: p.language || '',
              })),
            }),
          })
            .then((res) => {
              if (!res.ok) throw new Error('intros ' + res.status);
              return readIntroStream(res, (item) => {
                const src = batch.find((p) => p.fullName === item.name);
                const next = Object.assign({}, introRef.current);
                next[item.name] = {
                  one: item.one,
                  a: item.a || '',
                  b: item.b || '',
                  up: src ? src.pushedAt : '',
                  at: Date.now(),
                };
                introRef.current = next;
(next);
                setIntroCache(next);
              });
            })
            .catch(() => {
              /* 失败就保持规则版介绍，不再反复重试 */
            })
            .finally(() => {
              const marks = {};
              for (const p of batch) {
                delete inflightSet.current[p.fullName];
                marks[p.fullName] = true;
              }
              setTried((prev) => Object.assign({}, prev, marks));
            });
        });
      }, [view, introCache, tried]);

      const stale = registry ? daysBetween(registry.meta && registry.meta.generatedAt) : 0;
      const now = new Date();
      const dateText =
        now.getFullYear() + ' 年 ' + (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日 · 星期' + '日一二三四五六'[now.getDay()];
      const lead = view.lead;
      const leadIntro = lead ? introOf(lead) : null;

      const askAbout = (text) => {
        setQ(text);
        setAnswer(null);
      };

      return h(
        'div',
        { className: 'ddp-sheet' },
        h(Masthead, { registry, loading, onRefresh: load, dateText }),

        h(StatBar, { today: view.today.length, fresh: view.fresh.length, rising: view.rising.length, stale }),

        h(AskStrip, {
          value: q,
          onChange: setQ,
          onSend: send,
          running: !!(answer && answer.running),
          model: askModel,
          answer,
          onClear: () => setAnswer(null),
        }),

        error
          ? h('div', { className: 'ddp-fail' }, '榜单数据加载失败：' + error + '（dsh-recommend/registry.json 由 dsh-recommend 的 web 半供给）')
          : null,

        loading && !registry
          ? h('div', { className: 'ddp-skel' }, [0, 1, 2, 3, 4].map((i) => h('i', { key: i })))
          : lead
            ? h(LeadBox, {
                plugin: lead,
                zh: leadIntro,
                rank: view.today.indexOf(lead) + 1,
                installed: isInstalled(lead),
                why: (function () {
                  const days = Math.round(daysBetween(lead.pushedAt) || 0);
                  const bits = [];
                  if (Number.isFinite(days) && days <= 30) bits.push('近 30 天有提交');
                  const rank = view.today.indexOf(lead) + 1;
                  if (rank > 0) bits.push('今日综合分第 ' + rank);
                  if (lead.stars) bits.push('星标 ' + fmtStars(lead.stars));
                  return bits.join(' · ');
                })(),
                onAsk: askAbout,
              })
            : h('div', { className: 'ddp-empty' }, loading ? '正在取榜单…' : '这一窗里没有仓库有动静。'),

        h(TableSect, {
          title: '今日精选',
          hint: '近 ' + FRESH_WINDOW_DAYS + ' 天有提交 · 综合分排序 · ' + view.today.length + ' 条',
          empty: '这一窗里没有刚提交过的仓库。',
          rows: view.today.map((p, i) =>
            h(Row, {
              key: p.fullName,
              plugin: p,
              index: i,
              one: (introOf(p) || {}).one,
              installed: isInstalled(p),
              onAsk: askAbout,
            }),
          ),
        }),

        h(TableSect, {
          title: '新出现',
          hint: '近 ' + NEW_WINDOW_DAYS + ' 天收录 · 按星数 · ' + view.fresh.length + ' 条',
          empty: '这一窗里没有新仓库记录（上游停更时会是空）。',
          rows: view.fresh.map((p, i) =>
            h(Row, {
              key: p.fullName,
              plugin: p,
              index: i,
              one: (introOf(p) || {}).one,
              installed: isInstalled(p),
              onAsk: askAbout,
            }),
          ),
        }),

        prevStars
          ? h(TableSect, {
              title: '涨得最快',
              hint: '和上次打开时比 · star 增量',
              deltaHead: '增量',
              empty: '还没有涨幅为正的仓库。',
              rows: view.rising.map((r, i) =>
                h(Row, {
                  key: r.plugin.fullName,
                  plugin: r.plugin,
                  index: i,
                  delta: r.delta,
                  one: (introOf(r.plugin) || {}).one,
                  installed: isInstalled(r.plugin),
                  onAsk: askAbout,
                }),
              ),
            })
          : null,

        ghFresh.length
          ? h(TableSect, {
              title: 'GitHub 实时',
              hint: 'topic:dsh-plugin · 按星排序',
              empty: '',
              rows: ghFresh.map((p, i) =>
                h(Row, { key: p.fullName, plugin: p, index: i, one: (introOf(p) || {}).one, installed: isInstalled(p), onAsk: askAbout }),
              ),
            })
          : null,

        h(
          'footer',
          { className: 'ddp-foot' },
          h('span', null, '数据 dsh-recommend + GitHub · 中文介绍由本地模型生成并缓存（最多 200 条，按最久未用淘汰）'),
          h('span', null, '收录不等于安全背书，装之前先看一眼源码'),
        ),
      );
    }

    /* ───────────────────────── 版式 A：三栏看板骨架 ─────────────────────────
       这一版先只把「块」搭出来：报头 / 统计 / 咨询 / 头条 + 两张清单 / 快讯 / 页脚。
       全部固定在一屏里，谁超出谁在自己块里滚。数据接线留到下一步。
       想切回完整内容版：控制台执行 window.__DDP_FRAME = false 再刷新。  */

    /* 样式只注入一次；骨架版和内容版共用（以前只在内容版里注入，切成骨架就没样式了）。*/
    /** 参考条与正文链接的样式，单独一段，避免动到主样式表。*/
    const REF_CSS = [
      '.fr-a{color:#79b8ff;text-decoration:none;border-bottom:1px solid rgba(121,184,255,.35);}',
      '.fr-a:hover{border-bottom-color:#79b8ff;}',
      '.fr-refs{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--ddp-line);}',
      '.fr-refs-k{font-size:10px;letter-spacing:.12em;color:var(--ddp-faint);}',
      '.fr-ref{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border:1px solid var(--ddp-line);border-radius:999px;background:rgba(255,255,255,.03);}',
      '.fr-ref-n{font-family:var(--ddp-mono);font-size:11px;color:var(--ddp-ink);text-decoration:none;}',
      '.fr-ref-n:hover{color:#79b8ff;}',
      '.fr-ref-b{border:none;background:transparent;color:var(--ddp-faint);font-size:10.5px;cursor:pointer;padding:0 2px;text-decoration:none;font-family:var(--ddp-mono);}',
      '.fr-ref-b:hover{color:var(--ddp-ink);}',
      '.fr-ref-on{color:#79b8ff !important;cursor:default;}',
      '.fr-ref-b:disabled{cursor:default;}',
    ].join('');
    /* 包名 → 中文功能名。认不出来的包直接显示包名，不编造。 */
    const PLUGIN_ZH = {
      "dsh-better-sidebar": "侧边栏增强",
      "dsh-session-manager": "会话管理",
      "dsh-synapse": "非线性会话画布",
      "dsh-whale-widget": "余额小鲸鱼挂件",
      "dsh-daily-push": "每日推送",
      "dsh-plugin-wallpaper-engine": "动态壁纸",
      "dsh-worktable": "工作台",
      "dsh-codex": "Codex / ChatGPT 接入",
      "dsh-multiagent-console": "多代理控制台",
      "dsh-office-tools": "Office 文档工具",
      "canvas-workbench": "画布工作台",
      "billion-context": "上下文压缩",
      "dsh-token-ledger-pro": "Token 计费账本",
      "dsh-godot-skill": "Godot 游戏开发技能",
      "dsh-recommend": "插件排行",
      "what-sub-agents-doing-now": "子代理进度观测",
      "dsh-market": "插件市场（壳）",
      "safer-dsh-market": "安全市场",
      "@firetruck666/dsh-task-board": "任务看板",
      "dsh-acl-sandbox-patch": "沙箱权限补丁",
      "godot-tools-dsh-plugin": "Godot 工具"
    };
    function zhLabel(name) {
      return PLUGIN_ZH[name] || '';
    }
    /* 去掉 dsh- 前缀和作用域，留个短名字给变化条目用。 */
    function shortPkg(name) {
      const s0 = String(name || '');
      const bare = s0.indexOf('/') >= 0 ? s0.slice(s0.lastIndexOf('/') + 1) : s0;
      return bare.replace(/^dsh-/, '');
    }
    const WATCH_CSS = [
      '.ddp-wc-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;}',
      '.ddp-wc-zh{color:var(--ddp-accent);font-weight:600;font-size:13px;}',
      '.ddp-wc-pkg{font-family:var(--ddp-mono);font-size:11px;color:var(--ddp-faint);}',
      '.ddp-wc-txt{font-size:12px;color:var(--ddp-dim);margin-top:2px;}',
      '.ddp-wc-sub{font-size:11.5px;color:var(--ddp-faint);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ddp-watch-zh{color:var(--ddp-ink);font-weight:600;font-size:13.5px;}',
      '.ddp-watch-pkg{font-family:var(--ddp-mono);font-size:11px;color:var(--ddp-faint);}',
      '.ddp-watch-pkg:hover{color:var(--ddp-accent);}',
    ].join('');
    function ensureDdpCss() {
      if (typeof document === 'undefined' || !document.head) return;
      let style = document.getElementById('ddp-css');
      if (!style) {
        style = document.createElement('style');
        style.id = 'ddp-css';
        document.head.appendChild(style);
      }
      style.textContent =
        CSS + REF_CSS + WATCH_CSS + BADGE_CSS + DENSE_CSS + ZH_CSS + ALL_CSS + SUGGEST_CSS + CONSULT_CSS;
    }

    const FRAME_MODE = (function () {
      try {
        if (typeof window !== 'undefined' && window.__DDP_FRAME === false) return false;
      } catch (err) {
        /* 拿不到 window 就当骨架 */
      }
      return true;
    })();

    const SK_PER_COL = 5;

    /* 问题里出现的"像仓库名"的片段：owner/repo 或裸的 repo 名。 */
    /* 用户输入里常见的噪声词：以前把它们当仓库名去匹配，会匹配到 CSA/https 这种离谱结果 */
    const REPO_STOP = {
      https: 1, http: 1, github: 1, 'github.com': 1, com: 1, www: 1, git: 1, io: 1, html: 1,
      index: 1, blob: 1, tree: 1, main: 1, master: 1, raw: 1, readme: 1, issue: 1, issues: 1, releases: 1,
    };

    /** 从输入里认出 owner/repo：完整 GitHub 链接、owner/repo、带 .git / 带后续路径都认。
        旧写法用裸正则会从 https://github.com/a/b 里抠出 "github.com/a"，导致后面全对不上。 */
    function parseRepoRef(text) {
      const s0 = String(text == null ? '' : text);
      /* 1) 明确指向 GitHub 的链接（含 .git、后续路径、查询串） */
      const gh = s0.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:[\s\/#?]|$)/i);
      if (gh) return { owner: gh[1], repo: gh[2].replace(/\.git$/i, '') };
      /* 2) 其他站点的链接：跳过域名，取第一段路径 owner/repo */
      const web = s0.match(/[a-z][a-z0-9+.-]*:\/\/[^\s\/]+\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?![A-Za-z0-9_.\/-])/i);
      if (web && !REPO_STOP[web[1].toLowerCase()]) return { owner: web[1], repo: web[2].replace(/\.git$/i, '') };
      /* 3) 手写的 owner/repo：owner 不能是 https / github 这类噪声词（repo 允许任何名字，比如 CSA/https） */
      const bare = s0.match(/(?:^|[^A-Za-z0-9_.\/-])([A-Za-z0-9_.-]{2,})\/([A-Za-z0-9_.-]{2,})(?![A-Za-z0-9_.\/-])/);
      if (bare && !REPO_STOP[bare[1].toLowerCase()] && bare[1].indexOf('.') < 0) {
        return { owner: bare[1], repo: bare[2].replace(/\.git$/i, '') };
      }
      return null;
    }

    function repoWords(q) {
      const text = String(q || '');
      const words = text.match(/[A-Za-z0-9_.-]{3,}/g) || [];
      const seen = {};
      const out = [];
      for (const w of words) {
        const k = w.toLowerCase();
        if (seen[k]) continue;
        seen[k] = 1;
        out.push(w);
      }
      return out;
    }

    /* 把一句话拆成能用来找仓库的片段：英文名（≥2 字符，够短的片段也能命中）和中文词（≥2 字）。
       用户经常只记得半截名字（"rea"、"rever"）或者干脆只说用途（"逆向"），不能要求他写全 owner/repo。 */
    function queryTokens(q) {
      const text = String(q || '');
      const out = [];
      const seen = {};
      const push = (w) => {
        const v = String(w == null ? '' : w).replace(/^[-._]+|[-._]+$/g, '');
        const k = v.toLowerCase();
        if (!k || k.length < 2 || seen[k] || REPO_STOP[k]) return;
        seen[k] = 1;
        out.push(v);
      };
      for (const w of text.match(/[A-Za-z0-9_.-]{2,}/g) || []) push(w);
      for (const w of text.match(/[\u4e00-\u9fa5]{2,}/g) || []) push(w);
      return out;
    }

    /* 打分：名字全等最高，其次前缀、包含、owner/全名包含，再退到描述与标签。
       "rea" 会先给 morluto/rea（全等 1000），而不是被某个描述里恰好含 rea 的大仓库顶掉。 */
    /* 中文意图 → 英文关键词。榜单里的 description/topics 绝大多数是英文，
       只拿"逆向"两个字去比英文描述是比不上的，得先翻成 reverse 这一组。 */
    const ZH_CONCEPTS = [
      [/逆向|反编译|脱壳|破解|反汇编/, ['reverse', 'reverse-engineer', 'disassembl', 'decompil', 'ghidra', 'ida', 'binary']],
      [/壁纸|桌面美化|动态壁纸|桌面背景/, ['wallpaper', 'live-wallpaper', 'scene', 'desktop-bg']],
      [/爬虫|抓取|采集|蜘蛛/, ['crawl', 'spider', 'scrap', 'crawler']],
      [/语音|朗读|配音|念稿|播报/, ['tts', 'voice', 'speech', 'narrat']],
      [/音乐|音频|歌曲|作曲/, ['music', 'audio', 'song', 'melody']],
      [/视频|剪辑|动画/, ['video', 'clip', 'edit', 'animation']],
      [/图片|图像|生图|绘图|画图|截图/, ['image', 'picture', 'photo', 'paint', 'screenshot', 'vision']],
      [/记忆|长期记忆|回忆/, ['memory', 'recall', 'remember']],
      [/压缩|上下文|摘要/, ['compact', 'context', 'compress', 'summar']],
      [/搜索|检索|查找/, ['search', 'find', 'query', 'retriev']],
      [/翻译|多语言/, ['translat', 'i18n', 'locale']],
      [/文档|表格|幻灯片|演示/, ['docx', 'xlsx', 'pptx', 'document', 'office', 'presentation']],
      [/任务|看板|待办|清单/, ['task', 'todo', 'kanban', 'board', 'project']],
      [/画布|设计|排版|海报/, ['canvas', 'design', 'draw', 'layout', 'poster']],
      [/游戏|引擎/, ['game', 'godot', 'unity', 'engine']],
      [/安全|审计|权限|沙箱/, ['security', 'audit', 'acl', 'sandbox', 'permission']],
      [/用量|花费|计费|成本|余额/, ['usage', 'token', 'ledger', 'cost', 'billing', 'quota']],
      [/会话|历史|聊天记录/, ['session', 'history', 'conversation', 'chat']],
      [/侧边栏|界面|主题|美化/, ['sidebar', 'theme', 'ui', 'skin', 'beautif']],
      [/市场|插件商店/, ['market', 'registry', 'store']],
    ];

    /* 把一个词扩成一组：原词 + 同义英文词（中文才扩）。 */
    function expandToken(token) {
      const t = String(token || '').toLowerCase();
      const out = [t];
      if (!/[\u4e00-\u9fa5]/.test(t)) return out;
      for (const row of ZH_CONCEPTS) {
        if (row[0].test(t)) {
          for (const w of row[1]) if (out.indexOf(w) < 0) out.push(w);
          break;
        }
      }
      return out;
    }

    /* dsh- / dsh-plugin- / plugin- 这些前缀是壳的固定词，比前缀时先剥掉 */
    function repoCore(repo) {
      return String(repo || '').replace(/^(dsh|plugin|dsh-plugin)[-_]/i, '');
    }

    function scoreOne(p, t, weight) {
      const full = String(p.fullName || '').toLowerCase();
      const repo = full.split('/')[1] || '';
      const core = repoCore(repo);
      const desc = String(p.description || '').toLowerCase();
      const topics = Array.isArray(p.topics) ? p.topics.join(' ').toLowerCase() : '';
      let s = 0;
      if (repo === t) s = 1000;
      else if (t.length < 3 && !/[\u4e00-\u9fa5]/.test(t)) return 0; /* 一两个英文字符只认全等，否则全是噪声 */
      else if (core.indexOf(t) === 0) s = 620;
      else if (repo.indexOf(t) === 0) s = 600;
      else if (repo.indexOf(t) > 0) s = 460;
      else if (full.indexOf(t) >= 0) s = 380;
      else if (desc.indexOf(t) >= 0) s = 220;
      else if (topics.indexOf(t) >= 0) s = 150;
      if (!s) return 0;
      return Math.round(s * weight);
    }

    function scoreMatch(p, token) {
      const list = expandToken(token);
      let best = 0;
      for (let i = 0; i < list.length; i++) {
        const s = scoreOne(p, list[i], i === 0 ? 1 : 0.9);
        if (s > best) best = s;
      }
      if (!best) return 0;
      return best + Math.min(80, Math.log(Math.max(1, p.stars || 0)) * 6);
    }

    /* 在榜单里找候选：先按片段逐个试，名字全等的算"锁定"，其余按相关度排成"相近"。 */
    function findCandidates(q, registry, limit) {
      const max = limit || 5;
      const plugins = registry && Array.isArray(registry.plugins) ? registry.plugins : [];
      if (!plugins.length) return { exact: [], near: [], tokens: [] };
      const ref = parseRepoRef(q);
      const tokens = ref ? [ref.owner + '/' + ref.repo] : queryTokens(q);
      for (const w of tokens) {
        if (w.indexOf('/') >= 0) {
          const want = String(w).toLowerCase();
          const same = plugins.filter((p) => String(p.fullName || '').toLowerCase() === want);
          if (same.length) return { exact: same, near: [], tokens };
          continue;
        }
        const scored = [];
        for (const p of plugins) {
          const sc = scoreMatch(p, w);
          if (sc > 0) scored.push({ p: p, s: sc });
        }
        if (!scored.length) continue;
        scored.sort((a, b) => b.s - a.s || (b.p.stars || 0) - (a.p.stars || 0));
        const exact = scored.filter((x) => x.s >= 1000).map((x) => x.p).slice(0, max);
        const near = scored.filter((x) => x.s < 1000).map((x) => x.p).slice(0, max);
        return { exact: exact, near: near, tokens: tokens };
      }
      return { exact: [], near: [], tokens: tokens };
    }

    /* 一行候选：owner/repo · ★ · 几天前更新 */
    function candidateLine(p) {
      const bits = [String(p.fullName || '')];
      if (p.stars) bits.push('★' + fmtStars(p.stars));
      const d = Math.round(daysBetween(p.pushedAt) || 0);
      if (p.pushedAt) bits.push(d <= 0 ? '今天更新' : d + ' 天前更新');
      return bits.join(' · ');
    }

    /* ───────────────────────── 关联词表（搜索用） ─────────────────────────
       一个"场景"一行：
         core  用户真正会打出来的词；
         near  同一个场景里的衍生词（搜"书籍"时"书签、书壳"也要出来，但排在后面）；
         en    真正拿去比英文 description / topics 的词（GitHub 数据几乎都是英文）。
       权重：命中的原词 1.0；core 的中文近义 0.6；near 的中文 0.45；
             en 前半 0.9、后半 0.55。加词只改这个数组，不动逻辑。 */
    const LEXICON = [
      { id: 'bookmark', label: '书签收藏', core: ['书签', '收藏夹', '稍后读', '书签栏', '收藏'], near: ['收藏夹管理', '标签页', '书签同步'], en: ['bookmark', 'bookmarks', 'readlater', 'favorite', 'tabs', 'pin'] },
      { id: 'book', label: '读书', core: ['书籍', '读书', '阅读', '电子书', '小说'], near: ['书签', '书壳', '书架', '书评', '图书', '阅读器', '藏书', '听书'], en: ['book', 'ebook', 'epub', 'mobi', 'pdf', 'reader', 'reading', 'library', 'shelf', 'bookmark', 'kindle', 'novel'] },
      { id: 'notes', label: '笔记', core: ['笔记', '知识库', '知识管理', '文档库'], near: ['双链', '反链', '标签', '归档', '收藏'], en: ['note', 'notes', 'knowledge', 'wiki', 'obsidian', 'markdown', 'memo', 'clip', 'archive'] },
      { id: 'write', label: '写作', core: ['写作', '文案', '润色', '续写', '改稿'], near: ['大纲', '标题', '摘要', '校对'], en: ['writ', 'copywrit', 'polish', 'draft', 'outline', 'summar', 'proofread', 'rewrit'] },
      { id: 'task', label: '任务', core: ['任务', '待办', '看板', '清单', '项目管理'], near: ['日程', '提醒', '优先级', '分工'], en: ['task', 'todo', 'kanban', 'board', 'project', 'checklist', 'issue', 'jira', 'linear'] },
      { id: 'theme', label: '界面', core: ['界面', '主题', '美化', '皮肤', '外观'], near: ['深色', '浅色', '透明', '圆角', '字号', '布局'], en: ['theme', 'skin', 'ui', 'appearance', 'dark', 'light', 'layout', 'style', 'css'] },
      { id: 'wallpaper', label: '壁纸', core: ['壁纸', '桌面美化', '动态壁纸', '桌面背景'], near: ['屏保', '锁屏'], en: ['wallpaper', 'live-wallpaper', 'desktop', 'background', 'screensaver', 'scene'] },
      { id: 'iconfont', label: '图标字体', core: ['图标', '字体'], near: ['图标包', '表情'], en: ['icon', 'font', 'emoji', 'glyph', 'svg'] },
      { id: 'search', label: '搜索', core: ['搜索', '检索', '查找', '全文搜索'], near: ['索引', '过滤', '模糊搜索'], en: ['search', 'find', 'query', 'retriev', 'index', 'filter', 'grep'] },
      { id: 'memory', label: '记忆', core: ['记忆', '长期记忆', '回忆'], near: ['遗忘', '知识沉淀'], en: ['memory', 'recall', 'remember', 'memor', 'long-term'] },
      { id: 'context', label: '上下文', core: ['上下文', '压缩', '摘要'], near: ['裁剪', '截断', '预算'], en: ['context', 'compact', 'compress', 'summar', 'token', 'budget', 'truncat'] },
      { id: 'i18n', label: '翻译', core: ['翻译', '汉化', '多语言', '本地化'], near: ['字幕', '双语', '语种', '校对'], en: ['translat', 'i18n', 'locale', 'l10n', 'subtitle', 'patch', 'chinese'] },
      { id: 'doc', label: '文档', core: ['文档', '办公', '排版'], near: ['合同', '简历', '公文', '模板'], en: ['docx', 'word', 'document', 'office', 'report', 'resume', 'cv', 'contract'] },
      { id: 'sheet', label: '表格', core: ['表格', '数据表', '报表'], near: ['透视', '公式', '图表'], en: ['xlsx', 'excel', 'sheet', 'spreadsheet', 'csv', 'table', 'pivot', 'chart'] },
      { id: 'slide', label: '演示', core: ['幻灯片', '演示'], near: ['汇报', '演讲稿'], en: ['pptx', 'ppt', 'slide', 'presentation', 'deck', 'keynote'] },
      { id: 'pdf', label: 'PDF', core: ['扫描', '识别', '票据'], near: ['发票', '提取文字'], en: ['pdf', 'ocr', 'scan', 'tesseract', 'invoice', 'extract'] },
      { id: 'image', label: '图片', core: ['图片', '图像', '生图', '绘图', '画图'], near: ['修图', '抠图', '放大', '去背景', '水印'], en: ['image', 'picture', 'photo', 'paint', 'draw', 'vision', 'stable-diffusion', 'upscale', 'background', 'matting'] },
      { id: 'screenshot', label: '截图', core: ['截图', '录屏'], near: ['标注', '贴图', '抽帧'], en: ['screenshot', 'screen-capture', 'record', 'gif', 'snip', 'annotat'] },
      { id: 'video', label: '视频', core: ['视频', '剪辑', '转码', '压制'], near: ['封面', '分镜', '字幕'], en: ['video', 'clip', 'edit', 'ffmpeg', 'transcode', 'render', 'subtitle', 'cover', 'frame'] },
      { id: 'audio', label: '语音', core: ['语音', '朗读', '配音', '播报'], near: ['转写', '识别', '会议记录'], en: ['tts', 'voice', 'speech', 'narrat', 'transcri', 'whisper', 'asr'] },
      { id: 'music', label: '音乐', core: ['音乐', '音频', '歌曲', '作曲'], near: ['歌词', '歌单', '混音'], en: ['music', 'audio', 'song', 'melody', 'lyric', 'playlist', 'midi'] },
      { id: 'code', label: '代码', core: ['代码', '开发', '编程', '重构'], near: ['补全', '审查', '测试'], en: ['code', 'dev', 'refactor', 'lint', 'review', 'bug', 'complet', 'copilot'] },
      { id: 'terminal', label: '终端', core: ['终端', '命令行', '脚本'], near: ['批处理', '自动化'], en: ['terminal', 'shell', 'cli', 'bash', 'powershell', 'command', 'script'] },
      { id: 'git', label: 'Git', core: ['版本控制', '提交', '分支'], near: ['合并', '冲突', '仓库'], en: ['git', 'commit', 'branch', 'merge', 'rebase', 'repo', 'diff', 'pull-request'] },
      { id: 'browser', label: '浏览器', core: ['浏览器', '网页', '登录'], near: ['自动化', '点击', '填表'], en: ['browser', 'web', 'html', 'scrap', 'automat', 'selenium', 'playwright', 'click', 'form'] },
      { id: 'network', label: '网络', core: ['网络', '代理', '下载', '限速'], near: ['镜像', '端口'], en: ['network', 'proxy', 'download', 'vpn', 'dns', 'port', 'mirror', 'http'] },
      { id: 'security', label: '安全', core: ['安全', '审计', '权限', '沙箱'], near: ['加密', '密钥', '脱敏', '漏洞'], en: ['security', 'audit', 'acl', 'sandbox', 'permission', 'encrypt', 'secret', 'cve', 'malware'] },
      { id: 'usage', label: '用量', core: ['用量', '花费', '计费', '成本', '余额'], near: ['账单', '预算'], en: ['usage', 'token', 'ledger', 'cost', 'billing', 'quota', 'spend', 'price'] },
      { id: 'model', label: '模型', core: ['模型', '接口', '密钥'], near: ['切换模型', '本地模型', '推理'], en: ['model', 'api', 'provider', 'llm', 'openai', 'ollama', 'local-model', 'inference', 'key'] },
      { id: 'session', label: '会话', core: ['会话', '历史', '聊天记录'], near: ['导出', '搜索历史'], en: ['session', 'history', 'conversation', 'chat', 'log', 'export', 'archive'] },
      { id: 'mail', label: '邮件', core: ['邮件', '邮箱', '收件箱'], near: ['发信', '订阅', '退订'], en: ['mail', 'email', 'inbox', 'smtp', 'imap', 'newsletter', 'subscri'] },
      { id: 'calendar', label: '日程', core: ['日历', '日程', '会议'], near: ['时区', '待办'], en: ['calendar', 'schedule', 'meeting', 'remind', 'ical', 'timezone', 'event'] },
      { id: 'clipboard', label: '剪贴板', core: ['剪贴板', '复制', '粘贴'], near: ['片段', '历史'], en: ['clipboard', 'copy', 'paste', 'snippet', 'history'] },
      { id: 'database', label: '数据库', core: ['数据库', '查询'], near: ['备份', '迁移', '索引'], en: ['database', 'sql', 'query', 'backup', 'migrat', 'index', 'postgres', 'sqlite'] },
      { id: 'deploy', label: '部署', core: ['部署', '发布', '构建'], near: ['容器', '流水线'], en: ['deploy', 'release', 'ci', 'build', 'docker', 'container', 'pipeline', 'github-actions'] },
      { id: 'test', label: '测试', core: ['测试', '用例', '断言'], near: ['覆盖率', '回归'], en: ['test', 'unit', 'coverage', 'assert', 'e2e', 'bench'] },
      { id: 'learn', label: '学习', core: ['学习', '教程', '刷题', '课程'], near: ['考试', '单词', '复习'], en: ['learn', 'tutorial', 'course', 'quiz', 'anki', 'flashcard', 'study', 'exam'] },
      { id: 'money', label: '记账', core: ['记账', '财务', '账单', '支出'], near: ['预算', '发票', '报销'], en: ['finance', 'accounting', 'expense', 'budget', 'ledger', 'invoice', 'money'] },
      { id: 'health', label: '健康', core: ['健康', '运动', '睡眠', '饮食'], near: ['体重', '步数', '体检'], en: ['health', 'fitness', 'sleep', 'diet', 'workout', 'weight', 'habit'] },
      { id: 'game', label: '游戏', core: ['游戏', '引擎', '存档'], near: ['攻略', '像素'], en: ['game', 'godot', 'unity', 'mod', 'engine', 'pixel', 'save'] },
      { id: 'reverse', label: '逆向', core: ['逆向', '反编译', '脱壳', '破解', '反汇编'], near: ['调试', '注入'], en: ['reverse', 'reverse-engineer', 'disassembl', 'decompil', 'ghidra', 'ida', 'binary', 'hook', 'inject', 'debug'] },
      { id: 'crawl', label: '爬虫', core: ['爬虫', '抓取', '采集'], near: ['解析', '下载'], en: ['crawl', 'spider', 'scrap', 'crawler', 'parse', 'fetch'] },
      { id: 'market', label: '市场', core: ['市场', '插件商店', '插件'], near: ['榜单', '推荐', '发现'], en: ['market', 'marketplace', 'registry', 'store', 'plugin', 'discover', 'rank'] },
      { id: 'notify', label: '通知', core: ['通知', '提醒', '告警', '推送'], near: ['声音', '弹窗'], en: ['notify', 'notification', 'alert', 'push', 'remind', 'webhook', 'toast'] },
      { id: 'hotkey', label: '快捷键', core: ['快捷键', '热键', '键盘'], near: ['鼠标', '手势'], en: ['hotkey', 'shortcut', 'keybind', 'keyboard', 'gesture'] },
      { id: 'skill', label: '技能', core: ['技能', '工具集'], near: ['工作流', '自动化'], en: ['skill', 'toolkit', 'workflow', 'automat', 'agent-skill'] },
      { id: 'prompt', label: '提示词', core: ['提示词', '模板'], near: ['系统提示'], en: ['prompt', 'system-prompt', 'few-shot', 'template', 'instruction'] },
      { id: 'chart', label: '图表', core: ['统计', '可视化', '指标'], near: ['趋势', '报表'], en: ['chart', 'stat', 'visual', 'dashboard', 'metric', 'trend', 'plot'] },
      { id: 'file', label: '文件', core: ['文件', '文件夹', '重命名', '整理'], near: ['去重', '分类', '备份'], en: ['file', 'folder', 'rename', 'organiz', 'dedup', 'sort', 'backup'] },
    ];

    /* 每组预编译一个正则，只为判断"这个中文词属于哪个场景" */
    for (const g of LEXICON) {
      g._re = new RegExp('(' + g.core.concat(g.near).join('|') + ')');
    }

    /* 这些英文词在任何描述里都可能出现（"read epub books on desktop" 里的 desktop），
       权重压到最低，避免搜"壁纸"时命中的是一句 about 文本。 */
    const GENERIC_EN = new Set(['desktop', 'web', 'html', 'ui', 'code', 'dev', 'game', 'file', 'script', 'index', 'key', 'model', 'data', 'tool', 'text', 'copy', 'search', 'api', 'cli', 'json', 'http']);

    /** 把一个词扩成带权重的词组：原词 1.0，中文近义/衍生 0.6/0.45，英文前半 0.9、后半 0.55。
        一个词可能同时落在多个场景组里（"书签"既是读书的衍生词，也是"书签收藏"的核心词），
        落在核心词里的那组权重更高，这样搜"书签"时收藏类插件排在读书类前面。 */
    function expandWeighted(token) {
      const t = String(token == null ? '' : token).trim();
      if (!t) return [];
      const key = t.toLowerCase();
      const out = [{ w: key, weight: 1 }];
      const seen = {};
      seen[key] = 1;
      const push = (w, weight) => {
        const k = String(w).toLowerCase();
        if (!k || seen[k]) return;
        seen[k] = 1;
        out.push({ w: k, weight: GENERIC_EN.has(k) ? 0.25 : weight });
      };
      if (!/[\u4e00-\u9fa5]/.test(t)) return out;
      let matched = 0;
      for (const g of LEXICON) {
        if (!g._re.test(t)) continue;
        matched += 1;
        const inCore = g.core.some((w) => t === w || t.indexOf(w) >= 0 || w.indexOf(t) >= 0);
        /* 只是"沾边"的组降权，避免一次搜索把半个词表都拉进来 */
        const scale = inCore ? 1 : 0.55;
        for (const w of g.core) push(w, 0.6 * scale);
        for (const w of g.near) push(w, 0.45 * scale);
        const half = Math.ceil(g.en.length / 2);
        g.en.forEach((w, i) => push(w, (i < half ? 0.9 : 0.55) * scale));
      }
      if (matched) return out;
      /* 主表没命中时，退回老表（ZH_CONCEPTS），保证原有咨询行为不变 */
      for (const row of ZH_CONCEPTS) {
        if (!row[0].test(t)) continue;
        for (const w of row[1]) push(w, 0.7);
        break;
      }
      return out;
    }

    /* ───────────────────────── 搜索：状态 + 打分 ───────────────────────── */

    /** 搜索词放在模块级，三个版式（普通/骨架/紧凑）共用同一个输入框内容 */
    let searchQuery = '';
    const searchListeners = new Set();

    function setSearchQuery(v) {
      const next = String(v == null ? '' : v);
      if (next === searchQuery) return;
      searchQuery = next;
      searchListeners.forEach((fn) => {
        try {
          fn(next);
        } catch (err) {
          /* 某个订阅者挂了不影响别的 */
        }
      });
    }

    function useSearchQuery() {
      const [v, setV] = useState(searchQuery);
      useEffect(() => {
        searchListeners.add(setV);
        setV(searchQuery);
        return () => searchListeners.delete(setV);
      }, []);
      return v;
    }

    /* ───────────────────────── 咨询页：面板内切页 ───────────────────────── */

    /* 用户要求「全部在插件里做，不单独开页面」：搜索框常驻在顶上，
       点「问模型」就在同一块面板里切到咨询页，返回时搜索词和滚动位置都还在。
       状态放模块级，四个版式共用一份，切换版式不会丢。 */
    const CONSULT_QUICK = ['这周有什么值得装的', '能干什么', '有什么坑', '和我装的重复吗', '有没有替代品'];

    let consultOpen = false;
    let consultSeed = '';
    const consultListeners = new Set();

    function setConsult(open, seed) {
      const nextOpen = !!open;
      const nextSeed = seed == null ? consultSeed : String(seed);
      if (nextOpen === consultOpen && nextSeed === consultSeed) return;
      consultOpen = nextOpen;
      consultSeed = nextSeed;
      consultListeners.forEach((fn) => {
        try {
          fn({ open: consultOpen, seed: consultSeed });
        } catch (err) {
          /* 单个订阅者出错不影响别的 */
        }
      });
    }

    function useConsult() {
      const [v, setV] = useState({ open: consultOpen, seed: consultSeed });
      useEffect(() => {
        consultListeners.add(setV);
        setV({ open: consultOpen, seed: consultSeed });
        return () => consultListeners.delete(setV);
      }, []);
      return v;
    }

    /* 只用来决定「要不要多给一个问模型按钮」，绝不自动切页——
       自动切会把「想筛目录」的人硬拽进咨询，反而添乱。 */
    function looksLikeQuestion(q) {
      const s = String(q == null ? '' : q).trim();
      if (!s) return false;
      if (/^https?:\/\//i.test(s)) return true;
      if (/^[\w.-]+\/[\w.-]+$/.test(s)) return true;
      if (/[?？]$/.test(s)) return true;
      if (/(吗|呢|怎么|能不能|值不值|有没有|哪个|如何|为什么|推荐)/.test(s)) return true;
      return s.split(/\s+/).length >= 6;
    }

    /* ───────────────────────── 场景分类（"不知道搜什么"时的入口） ───────────────────────── */

    /* 点卡片不是"输入一个词再扩展"，而是直接把这组词当搜索条件。
       所以分类名不必是任何插件的描述词，也能搜到东西——这正是它比"猜关键词"强的地方。 */
    const SCENE_PRIMARY = ['book', 'video', 'notes', 'doc', 'image', 'theme', 'wallpaper', 'search', 'memory', 'i18n', 'code', 'task'];

    let sceneId = '';
    const sceneListeners = new Set();

    function setScene(id) {
      const next = String(id || '');
      if (next === sceneId) return;
      sceneId = next;
      sceneListeners.forEach((fn) => {
        try {
          fn(next);
        } catch (err) {
          /* 同上：单个订阅者出错不影响其他 */
        }
      });
    }

    function useScene() {
      const [v, setV] = useState(sceneId);
      useEffect(() => {
        sceneListeners.add(setV);
        setV(sceneId);
        return () => sceneListeners.delete(setV);
      }, []);
      return v;
    }

    function sceneById(id) {
      for (const g of LEXICON) if (g.id === id) return g;
      return null;
    }

    /** 一组场景词 → [{w, weight}]：组名 1.0、核心 0.6、衍生 0.45、英文 0.9/0.55 */
    function sceneTerms(g) {
      if (!g) return [];
      const out = [];
      const seen = {};
      const push = (w, weight) => {
        const k = String(w).toLowerCase();
        if (!k || seen[k]) return;
        seen[k] = 1;
        out.push({ w: k, weight: GENERIC_EN.has(k) ? 0.25 : weight });
      };
      push(g.label, 1);
      for (const w of g.core) push(w, 0.6);
      for (const w of g.near) push(w, 0.45);
      const half = Math.ceil(g.en.length / 2);
      g.en.forEach((w, i) => push(w, i < half ? 0.9 : 0.55));
      return out;
    }

    /** 查询 → 去重后的 [{w, weight}]（同一个词命中多次取最高权重） */
    function searchTerms(q) {
      const toks = queryTokens(q);
      if (!toks.length) return [];
      const map = new Map();
      for (const t of toks) {
        for (const it of expandWeighted(t)) {
          const k = String(it.w).toLowerCase();
          const prev = map.get(k);
          if (!prev || prev.weight < it.weight) map.set(k, { w: it.w, weight: it.weight });
        }
      }
      return Array.from(map.values());
    }

    /** 一行仓库对一组词的得分：命中词累加，命中两个以上给加成，再加星数（对数，封顶 80） */
    function matchScore(row, terms) {
      let total = 0;
      let hits = 0;
      for (const it of terms) {
        const s = scoreOne(row, it.w, it.weight);
        if (s > 0) {
          total += s;
          hits += 1;
        }
      }
      if (!hits) return 0;
      return total + (hits > 1 ? 150 : 0) + Math.min(80, Math.log(Math.max(1, row.stars || 0)) * 6);
    }

    /* 低于这个分不算命中：否则只靠一个通用词（desktop/web）或星数加成也能挤进来 */
    const SEARCH_MIN_SCORE = 150;

    function applySearch(rows, terms, limit) {
      const list = Array.isArray(rows) ? rows : [];
      if (!terms.length) return list;
      const scored = [];
      for (const r of list) {
        const s = matchScore(r, terms);
        if (s >= SEARCH_MIN_SCORE) scored.push({ r, s });
      }
      scored.sort((a, b) => b.s - a.s || (b.r.stars || 0) - (a.r.stars || 0));
      return scored.slice(0, limit || 30).map((x) => x.r);
    }

    /* ───────────────────────── 全站搜索（宿主替我们打 GitHub） ───────────────────────── */

    /* 为什么不在浏览器直接打 api.github.com：
       1) 跨域 + 未登录 60 次/小时的 IP 级限流，浏览器里没法带令牌；
       2) 宿主那边本来就有 GH_HEADERS 和磁盘缓存，同一套凭证两处通用。
       所以前端只负责"把中文翻成英文词"，请求交给宿主。*/
    const SEARCH_URL = '/api/daily-consult.search';
    const REMOTE_TTL_MS = 5 * 60 * 1000;
    const remoteSearchCache = new Map();

    /** 只把能进 GitHub 查询的英文词送出去；中文词和 "desktop/ui" 这类通用词在这里就丢掉，
        因为 OR 查询里每多一个通用词，就多一批不相干的仓库。*/
    function englishTerms(terms) {
      const scored = [];
      for (const it of terms || []) {
        const w = String((it && it.w) || it || '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9+.#-]{1,24}$/.test(w)) continue;
        if (GENERIC_EN.has(w)) continue;
        if (scored.some((x) => x.w === w)) continue;
        scored.push({ w, weight: Number((it && it.weight) || 0) });
      }
      scored.sort((a, b) => b.weight - a.weight);
      return scored.slice(0, 6).map((x) => x.w);
    }

    function useRemoteSearch(q, sc) {
      const [st, setSt] = useState({ status: 'idle', items: [], total: 0, error: null, rate: null, q: '' });
      const termKey = useMemo(() => {
        const g = sceneById(sc);
        return englishTerms(g ? sceneTerms(g) : searchTerms(q)).join(',');
      }, [q, sc]);
      const text = String(q || '').trim();
      const active = !!termKey && (!!sc || text.length > 0);
      const cacheKey = (sc ? 'scene:' + sc : 'q:' + text.toLowerCase()) + '|' + termKey;

      useEffect(() => {
        if (!active) {
          setSt({ status: 'idle', items: [], total: 0, error: null, rate: null, q: '' });
          return undefined;
        }
        const hit = remoteSearchCache.get(cacheKey);
        if (hit && Date.now() - hit.at < REMOTE_TTL_MS) {
          setSt(Object.assign({}, hit.payload, { status: 'ready' }));
          return undefined;
        }
        let alive = true;
        /* 600ms 防抖：中文输入法里每敲一个字母都会变，不留这个间隔会打出十几次请求 */
        const timer = setTimeout(() => {
          setSt((s) => Object.assign({}, s, { status: 'loading', error: null }));
          fetch(
            SEARCH_URL +
              '?q=' +
              encodeURIComponent(text) +
              '&terms=' +
              encodeURIComponent(termKey) +
              '&scope=all',
          )
            .then((r) => r.json())
            .then((j) => {
              if (!alive) return;
              if (!j || j.ok === false) {
                setSt({
                  status: 'error',
                  items: [],
                  total: 0,
                  error: (j && j.error) || 'fail',
                  rate: (j && j.rate) || null,
                  q: (j && j.q) || '',
                });
                return;
              }
              /* 现在搜的是整个 GitHub：插件、软件、什么仓库都会回来。
                 不再把非插件的丢掉，只标一下——非插件的行不给「装」按钮，点开还是去 GitHub。*/
              const items = (j.items || [])
                .map(denseRow)
                .filter(Boolean)
                .map((r) => Object.assign({}, r, { isPlugin: looksLikeDshPlugin(r) }));
              const payload = { items, total: j.total || items.length, rate: j.rate || null, q: j.q || '' };
              remoteSearchCache.set(cacheKey, { at: Date.now(), payload });
              setSt(Object.assign({ status: 'ready', error: null }, payload));
            })
            .catch(() => {
              if (alive) setSt({ status: 'error', items: [], total: 0, error: 'network', rate: null, q: '' });
            });
        }, 600);
        return () => {
          alive = false;
          clearTimeout(timer);
        };
      }, [active, cacheKey, termKey, text]);

      return st;
    }

    /** 全站搜索的空态文案：把"为什么没结果"说清楚，而不是只说"没搜到" */
    function remoteEmptyText(rs) {
      if (rs.status === 'loading') return '正在搜 GitHub…';
      if (rs.status === 'error') {
        if (rs.error === 'rate_limited') {
          const mins =
            rs.rate && rs.rate.resetAt ? Math.max(1, Math.ceil((rs.rate.resetAt - Date.now()) / 60000)) : null;
          return (
            'GitHub 搜索限流了' +
            (mins ? '，约 ' + mins + ' 分钟后再试' : '，稍后再试') +
            (rs.rate && rs.rate.hasToken === false ? '（配 GITHUB_TOKEN 可提高额度）' : '')
          );
        }
        if (rs.error === 'no_terms') return '这个词没有对应的英文关键词，换一个词，或者点上面的分类。';
        if (rs.error === 'network') return '连不上 GitHub。';
        return '搜索失败（' + rs.error + '）。';
      }
      if (rs.status === 'idle') return '输入一个字或点一个分类就会搜全站。';
      return '全站没搜到。换个说法试试，或者点上面的分类。';
    }

    /* ───────────────────────── 数据源：GitHub / ∩ / npm ───────────────────────── */
    /* 两个源的东西不一样：GitHub 有星数和提交时间，npm 有版本、发布日期和搜索打分。
       所以不做合并，而是标题旁边一个 G/∩/N 开关，整个面板换一套数据看。
       ∩ 是第三种看法：拿 GitHub 星数采样（默认前 300）和 npm 243 条对照，
       分「只在 GitHub / 两边都有 / 只在 npm」三列——两边口径不同，比例本来就悬殊。 */
    const NPM_URL = '/api/daily-consult.npm';
    const NPM_TTL_MS = 5 * 60 * 1000;
    const npmStore = new Map();
    const SRC_KEY = 'dsh-daily-push:source';
    const SRC_ORDER = ['gh', 'both', 'npm'];

    let srcMode = 'gh';
    try {
      const saved = window.localStorage.getItem(SRC_KEY);
      if (saved === 'npm' || saved === 'gh' || saved === 'both') srcMode = saved;
    } catch (err) {
      srcMode = 'gh';
    }
    const srcListeners = new Set();
    function setSource(v) {
      srcMode = v === 'npm' || v === 'both' ? v : 'gh';
      try {
        window.localStorage.setItem(SRC_KEY, srcMode);
      } catch (err) {
        /* 存不了就只在内存里切 */
      }
      srcListeners.forEach((fn) => fn(srcMode));
    }
    function nextSource(v) {
      const i = SRC_ORDER.indexOf(v);
      if (i < 0) return 'gh';
      return SRC_ORDER[(i + 1) % SRC_ORDER.length];
    }
    function useSource() {
      const [v, setV] = useState(srcMode);
      useEffect(() => {
        const fn = (x) => setV(x);
        srcListeners.add(fn);
        setV(srcMode);
        return () => srcListeners.delete(fn);
      }, []);
      return v;
    }

    /* GitHub 星数采样：∩ 屏的左边数据，宿主取 3 页（300 条）并缓存 6 小时。 */
    const GH_TOP_URL = '/api/daily-consult.ghtop?pages=3';
    const GH_TOP_TTL_MS = 5 * 60 * 1000;
    const ghTopStore = new Map();
    function useGhTop(reloadKey, active) {
      const [st, setSt] = useState({ status: 'loading', items: [], error: null, pages: 0 });
      useEffect(() => {
        if (!active) return undefined;
        const hit = ghTopStore.get('top');
        if (!reloadKey && hit && Date.now() - hit.at < GH_TOP_TTL_MS) {
          setSt({ status: 'ready', items: hit.items, error: null, pages: hit.pages });
          return undefined;
        }
        let alive = true;
        setSt((s) => Object.assign({}, s, { status: s.items && s.items.length ? s.status : 'loading' }));
        fetch(GH_TOP_URL)
          .then((r) => r.json())
          .then((j) => {
            if (!alive) return;
            if (!j || j.ok === false) {
              setSt({ status: 'error', items: [], error: (j && j.error) || 'fail', pages: 0 });
              return;
            }
            const items = j.items || [];
            ghTopStore.set('top', { at: Date.now(), items, pages: j.pages || 0 });
            setSt({ status: 'ready', items, error: null, pages: j.pages || 0 });
          })
          .catch(() => {
            if (alive) setSt({ status: 'error', items: [], error: 'network', pages: 0 });
          });
        return () => {
          alive = false;
        };
      }, [reloadKey, active]);
      return st;
    }

    /* 先画后补：第一趟只拿 243 条元数据（约 2 秒），第二趟再补下载量（约 2~3 秒）。
       两趟是分开的请求，所以列表不用等下载量就能画出来；「最常被用」那一列会先按相关度排，
       下载量到了再自动跳成按下载排。 */
    function useNpmSource(reloadKey, active) {
      const [st, setSt] = useState({ status: 'loading', items: [], error: null, enriching: false });
      useEffect(() => {
        if (active === false) return undefined;
        const hit = npmStore.get('all');
        if (!reloadKey && hit && Date.now() - hit.at < NPM_TTL_MS) {
          setSt({ status: 'ready', items: hit.items, error: null, enriching: !!hit.enriching });
          return undefined;
        }
        let alive = true;
        setSt((s) => Object.assign({}, s, { status: s.items && s.items.length ? s.status : 'loading' }));
        fetch(NPM_URL)
          .then((r) => r.json())
          .then((j) => {
            if (!alive) return;
            if (!j || j.ok === false) {
              setSt({ status: 'error', items: [], error: (j && j.error) || 'fail', enriching: false });
              return;
            }
            const items = j.items || [];
            const need = j.dlDone !== true;
            npmStore.set('all', { at: Date.now(), items, enriching: need });
            setSt({ status: 'ready', items, error: null, enriching: need });
            if (!need) return undefined;
            return fetch(NPM_URL + '?dl=1')
              .then((r) => r.json())
              .then((j2) => {
                if (!alive || !j2 || j2.ok === false) return;
                const full = j2.items || items;
                npmStore.set('all', { at: Date.now(), items: full, enriching: false });
                setSt({ status: 'ready', items: full, error: null, enriching: false });
              })
              .catch(() => {
                if (alive) setSt((s) => Object.assign({}, s, { enriching: false }));
              });
          })
          .catch(() => {
            if (alive) setSt((s) => (s.items && s.items.length ? Object.assign({}, s, { enriching: false }) : { status: 'error', items: [], error: 'network', enriching: false }));
          });
        return () => {
          alive = false;
        };
      }, [reloadKey, active]);
      return st;
    }

    /** npm 没有星，排序只能靠它自己的打分：发布日期 / popularity / maintenance。
     *  搜索时三层都先按词筛一遍，保留"这个包确实跟词有关"的行。 */
    function npmFilter(rows, terms) {
      if (!terms || !terms.length) return rows || [];
      return (rows || []).filter((r) => matchScore(r, terms) >= 0.35);
    }

    /** 排序用三个真信号：发布日期、本周下载量（宿主批量取的）、npm 自己的相关度打分。
     *  npm 搜索返回的 score.detail 在这一批里恒等于 1，所以不能用它排序。 */
    function npmBuckets(items, terms) {
      /* 官方包在底部「官方仓库」卡里，这里不再出现 */
      const hit = npmFilter(items, terms).filter((p) => !isOfficialRow(p));
      const by = (fn) => hit.slice().sort(fn).slice(0, 15);
      const dl = (p) => Number(p && p.downloads) || 0;
      const rel = (p) => Number(p && p.relevance) || 0;
      const anyDl = hit.some((p) => dl(p) > 0);
      return {
        total: hit.length,
        date: by((a, b) => String(b.date || '').localeCompare(String(a.date || ''))),
        /* 下载量取不到（接口 429）时退回相关度，至少还有顺序 */
        hot: by(anyDl ? (a, b) => dl(b) - dl(a) : (a, b) => rel(b) - rel(a)),
        kept: by((a, b) => rel(b) - rel(a)),
      };
    }

    /** 下载量：114046 → 114k，几千的显示 7.7k。 */
    function npmNum(n) {
      const v = Number(n) || 0;
      if (v <= 0) return '—';
      if (v >= 10000) return Math.round(v / 1000) + 'k';
      if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
      return String(v);
    }

    /** owner/repo 归一：npm 行没有仓库地址时只有包名，这种永远进不了"两边都有"。 */
    function repoKeyOf(name) {
      const s = String(name || '').trim().toLowerCase();
      return s.includes('/') ? s : '';
    }

    /** ∩：GitHub 星数采样（gh）与 npm 名单（np）对照，分三桶。
     *  注意这不是"全量交集"——gh 只是按星数的前 N 条，npm 只是关键词命中的那批，
     *  所以"只在 GitHub"= 没在 npm 名单里，"只在 npm"= 仓库没进星数采样（或压根没仓库）。 */
    function intersectBuckets(ghItems, npmItems, terms, limit) {
      const cap = limit || 15;
      const gh = Array.isArray(ghItems) ? ghItems : [];
      const np = Array.isArray(npmItems) ? npmItems : [];
      const t = Array.isArray(terms) && terms.length ? terms : null;

      let ghRows = gh.map((r) => denseRow(r)).filter(Boolean);
      /* topic:dsh-plugin 这个标签被滥用得厉害：按星排序的前几名是 morluto/rea(45万★) 这种
         跟插件无关的仓库。先按"名字带 dsh / 描述提 deepseek harness"筛一道，
         实测 300 条 → 179 条，否则"只在 GitHub"整列都是噪音。 */
      ghRows = ghRows.filter((r) => looksLikeDshPlugin(r));
      if (t) {
        const keep = ghRows.filter((r) => matchScore(r, t) > 0);
        if (keep.length) ghRows = keep;
      }

      const ghByKey = new Map();
      for (const r of ghRows) {
        const k = repoKeyOf(r.fullName);
        if (k) ghByKey.set(k, r);
      }

      /* npm 行本身已经是 denseRow 形状（handleNpm 在宿主侧就映射过），再 denseRow 一次会丢 name */
      const npmRows = np
        .map((p) => (p && p.fullName && p.source === 'npm' ? p : denseRow(p) || p))
        .filter((p) => p && p.fullName);
      const kept = t ? npmRows.filter((p) => matchScore(p, t) >= 0.35) : npmRows;

      const both = [];
      const npmOnly = [];
      for (const p of kept) {
        const k = repoKeyOf(p.fullName);
        const g = k ? ghByKey.get(k) : null;
        if (g) {
          both.push(
            Object.assign({}, p, {
              /* 两边都有：显示 npm 包名（可直接装），星数用 GitHub 的 */
              name: p.name || '',
              displayName: p.name || p.displayName,
              fullName: p.fullName,
              stars: g.stars || p.stars || 0,
              pushedAt: g.pushedAt || p.pushedAt,
              description: p.description || g.description,
              source: 'both',
            }),
          );
        } else {
          npmOnly.push(p);
        }
      }

      const bothKeys = new Set(both.map((p) => repoKeyOf(p.fullName)));
      const ghOnly = ghRows.filter((r) => !bothKeys.has(repoKeyOf(r.fullName)));

      const byStars = (a, b) => (b.stars || 0) - (a.stars || 0);
      const byDate = (a, b) => String(b.date || b.pushedAt || '').localeCompare(String(a.date || a.pushedAt || ''));
      const anyDl = npmOnly.some((p) => Number(p.downloads) > 0);
      const byDl = (a, b) => (Number(b.downloads) || 0) - (Number(a.downloads) || 0);

      return {
        ghTotal: ghRows.length,
        npmTotal: kept.length,
        both: both.sort(byStars).slice(0, cap),
        ghOnly: ghOnly.sort(byStars).slice(0, cap),
        npmOnly: npmOnly.slice().sort(anyDl ? byDl : byDate).slice(0, cap),
        bothCount: both.length,
        ghOnlyCount: ghOnly.length,
        npmOnlyCount: npmOnly.length,
      };
    }

    /* ═════════ 0.2.0 全量数据：GitHub 1000 + npm 2500，按 owner/repo 归一 ═════════
       .all 一次给回两边全量（宿主磁盘缓存 6 小时），.all.dl 只补下载量。
       全量数组只住在模块级 store 里；进 React 的永远是"这一屏该画的那几十行"。 */
    const ALL_URL = '/api/daily-consult.all';
    const ALL_DL_URL = '/api/daily-consult.all.dl';
    const ALL_TTL_MS = 6 * 60 * 60 * 1000;
    const A_STEP = 15;
    const allStore = new Map();


    /* ── 猜你喜欢：本地扫描 → 画像 → 目录检索 ───────────────────────────
       模型只出「缺什么能力 + 英文关键词」，插件由本地目录检索给出，
       所以不会推荐不存在的包；检索不到的需求直接不显示（宁缺勿滥）。 */
    const SUGGEST_URL = '/api/daily-consult.suggest';
    const SESSIONS_URL = '/api/daily-consult.sessions';
    const SCAN_URL = '/api/daily-consult.scan';
    const PICK_KEY = 'ddp.sess.pick';
    const DISMISS_KEY = 'ddp.sug.dismiss';

    function readPick() {
      try {
        const v = JSON.parse(localStorage.getItem(PICK_KEY) || '[]');
        return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 3) : [];
      } catch (e) {
        return [];
      }
    }

    function writePick(list) {
      try {
        localStorage.setItem(PICK_KEY, JSON.stringify((list || []).slice(0, 3)));
      } catch (e) {
        /* 隐私模式下写不了，忽略 */
      }
    }

    function readDismiss() {
      try {
        const v = JSON.parse(localStorage.getItem(DISMISS_KEY) || '{}');
        return v && typeof v === 'object' ? v : {};
      } catch (e) {
        return {};
      }
    }

    function writeDismiss(map) {
      try {
        localStorage.setItem(DISMISS_KEY, JSON.stringify(map || {}));
      } catch (e) {
        /* ignore */
      }
    }

    /** 最近会话清单（标题 + 工作区 + 大小），只读，用于勾选。 */
    function useSessions(active) {
      const [st, setSt] = useState({ status: 'idle', items: [] });
      useEffect(() => {
        if (!active) return undefined;
        let dead = false;
        fetch(SESSIONS_URL + '?limit=24')
          .then((r) => r.json())
          .then((j) => {
            if (!dead) setSt({ status: 'ready', items: (j && j.sessions) || [] });
          })
          .catch(() => {
            if (!dead) setSt({ status: 'error', items: [] });
          });
        return () => {
          dead = true;
        };
      }, [active]);
      return st;
    }

    /** 全量目录 → 一个扁平的候选池（G 与 N 归一，G 优先）。 */
    function suggestPool(ghItems, npmItems) {
      const out = [];
      const seen = {};
      for (const r of ghItems || []) {
        if (!r) continue;
        const row = denseRow(r);
        const key = allKeyOf(row);
        if (!key || seen[key]) continue;
        if (!looksLikeDshPlugin(row)) continue;
        if (isOfficialRow(row)) continue;
        seen[key] = 1;
        out.push(Object.assign({}, row, { badge: 'G' }));
      }
      for (const p of npmItems || []) {
        if (!p || !p.name) continue;
        if (isOfficialRow(p)) continue;
        const key = allKeyOf(p);
        if (!key || seen[key]) continue;
        seen[key] = 1;
        out.push(
          Object.assign({}, p, {
            badge: 'N',
            url: p.repoUrl || p.npmUrl || 'https://www.npmjs.com/package/' + p.name,
          }),
        );
      }
      return out;
    }

    /** 需求 → 候选池检索：每条需求最多 per 个，跨需求去重，命中不了的需求直接丢掉。 */
    function matchNeeds(needs, pool, opts) {
      const limit = (opts && opts.limit) || 5;
      const per = (opts && opts.per) || 2;
      const skip = (opts && opts.skip) || {};
      const used = {};
      const out = [];
      for (const need of needs || []) {
        if (!need) continue;
        const keys = Array.isArray(need.keys) ? need.keys.join(' ') : String(need.keys || '');
        if (!keys.trim()) continue;
        const terms = searchTerms(keys);
        const scored = [];
        for (const row of pool || []) {
          if (!row || !row.fullName || used[row.fullName]) continue;
          if (skip[row.fullName]) continue;
          const score = matchScore(row, terms);
          if (score > 0) scored.push({ row, score });
        }
        if (!scored.length) continue;
        scored.sort((a, b) => b.score - a.score);
        const rows = scored.slice(0, per).map((x) => x.row);
        for (const r of rows) used[r.fullName] = 1;
        out.push({ title: String(need.title || '').slice(0, 24), why: String(need.why || '').slice(0, 60), rows });
        if (out.length >= limit) break;
      }
      return out;
    }

    /** 画像：POST 一次，宿主侧扫本机 → 问模型 → 回 5-6 条需求。 */
    function useSuggest(active, reloadKey, sessions) {
      const [st, setSt] = useState({ status: 'idle', needs: [], mode: '', at: 0, chars: 0, error: '', model: '' });
      const key = (sessions || []).join(',');
      useEffect(() => {
        if (!active) return undefined;
        let dead = false;
        setSt((s) => Object.assign({}, s, { status: 'loading' }));
        fetch(SUGGEST_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessions: sessions || [], force: reloadKey > 0 }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (dead) return;
            if (!j || j.ok === false) {
              setSt({ status: 'error', needs: [], mode: '', at: 0, chars: 0, error: (j && j.error) || 'fail', model: '' });
              return;
            }
            setSt({
              status: 'ready',
              needs: j.needs || [],
              mode: j.mode || '',
              at: Number(j.at) || Date.now(),
              chars: Number(j.chars) || 0,
              error: '',
              model: j.model || '',
            });
          })
          .catch(() => {
            if (!dead) setSt({ status: 'error', needs: [], mode: '', at: 0, chars: 0, error: 'network', model: '' });
          });
        return () => {
          dead = true;
        };
      }, [active, reloadKey, key]);
      return st;
    }

    const SUG_ERR = {
      network: '连不上宿主，稍后再试',
      fail: '画像没取到',
      no_needs: '模型没给出可用建议',
      '拿不到默认模型': '这台机器没接上模型',
    };

    function SuggestRow(props) {
      const r = props.row;
      const name = r.displayName || r.name || r.fullName;
      return h(
        'div',
        { className: 'sg-row' },
        h(
          'a',
          { className: 'sg-name', href: r.url, target: '_blank', rel: 'noreferrer', title: r.description || name },
          name,
          r.badge === 'N' ? h('i', { className: 'dsk-sb' }, 'N') : null,
          r.stars ? h('span', { className: 'sg-star' }, fmtStars(r.stars)) : null,
        ),
        h('button', { className: 'dsk-cp', title: '复制安装命令', onClick: () => copyText(installCmd(r)) }, '装'),
        h('button', { className: 'sg-no', title: '不感兴趣（本地记住）', onClick: () => props.onDismiss(r.fullName) }, '×'),
      );
    }

    /** 「猜你喜欢」块：跟榜单同一套卡片（.dsk-col），命中行也用同一套行（.dsk-row），
     *  这样图、描述、星数、装/关注的位置都跟左边三列对齐，不用再学一套排版。 */
    function SuggestPanel(props) {
      const st = props.st;
      const rows = props.rows || [];
      const busy = st.status === 'loading';
      const total = rows.reduce((n, x) => n + ((x.rows || []).length), 0);
      const basis =
        st.status === 'ready'
          ? '扫了 ' + (st.chars || 0).toLocaleString('zh-CN') + ' 字' +
            (st.mode === 'popular' ? ' · 模型不可用，用的热门方向兜底' : '') + ' · ' + hhmm(st.at)
          : st.status === 'error'
            ? '没取到画像：' + (SUG_ERR[st.error] || st.error)
            : '正在看你的工作区、看板与会话…';
      const body = busy
        ? h('div', { className: 'dsk-empty' }, '第一次要扫一遍本机，约 1-2 秒…')
        : st.status === 'error'
          ? h('div', { className: 'dsk-empty' }, '画像失败：' + (SUG_ERR[st.error] || st.error))
          : !rows.length
            ? h('div', { className: 'dsk-empty' }, st.needs && st.needs.length ? '推出来的方向在目录里没找到对得上的，宁缺勿滥。' : '暂时没有建议。')
            : rows.map((need, i) =>
                h(
                  'div',
                  { key: i, className: 'sg-need' },
                  h(
                    'div',
                    { className: 'sg-nh' },
                    h('b', null, need.title),
                    need.why ? h('s', null, need.why) : null,
                  ),
                  (need.rows || []).map((r, j) =>
                    h(DenseRowView, {
                      key: r.fullName,
                      p: r,
                      idx: j,
                      via: r.badge === 'N' ? 'npm' : 'gh',
                      metric: r.badge === 'N' ? npmNum(r.downloads) : '★' + fmtStars(r.stars),
                      zh: props.zh,
                      watched: props.watched,
                      onWatch: props.onWatch,
                      onDismiss: props.onDismiss,
                    }),
                  ),
                ),
              );
      return h(
        'section',
        { className: 'dsk-col dsk-sug' },
        h(
          'div',
          { className: 'dsk-ch' },
          h('h2', null, '猜你喜欢'),
          h('span', { className: 'k' }, 'by 本机画像'),
          h('span', { className: 'c' }, String(total)),
          h('button', { className: 'dsk-btn sg-refresh', disabled: busy, onClick: props.onRefresh }, busy ? '…' : '换一批'),
        ),
        h('div', { className: 'dsk-body' }, h('div', { className: 'sg-basis' }, basis), body),
        h('div', { className: 'sg-foot' }, '只发结构摘要（文件名/标题/依赖名），不发正文'),
      );
    }

    /** ⚙ 里的扫描设置：勾会话 + 看这次会发什么。 */
    function ScanBox(props) {
      const sess = useSessions(true);
      const [open, setOpen] = useState(false);
      const [pv, setPv] = useState('');
      const [busy, setBusy] = useState(false);
      const pick = props.pick || [];

      const toggle = (id) => {
        const next = pick.indexOf(id) >= 0 ? pick.filter((x) => x !== id) : pick.concat([id]).slice(0, 3);
        props.onChange(next);
      };

      const preview = () => {
        setBusy(true);
        setPv('正在扫…');
        fetch(SUGGEST_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ preview: true, sessions: pick }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            setPv(j && j.ok ? j.digest : '预览失败：' + ((j && j.error) || '未知'));
          })
          .catch(() => {
            setBusy(false);
            setPv('预览失败：连不上宿主');
          });
      };

      return h(
        'div',
        { className: 'dsk-token dsk-scan' },
        h(
          'div',
          { className: 'tk-h' },
          h('b', null, '猜你喜欢的数据来源'),
          h('span', { className: 'tk-s' }, pick.length ? '已勾 ' + pick.length + ' 个会话' : '默认只扫工作区标题，不带正文'),
          h('button', { className: 'dsk-btn', onClick: () => setOpen(!open) }, open ? '收起' : '设置'),
        ),
        open
          ? h(
              'div',
              { className: 'tk-in tk-col' },
              h('div', { className: 'tk-note' }, '扫描范围、刷新间隔、会话正文字数在「设置 → 插件 → 每日推送」里改。下面只挑这次带哪几个会话的正文。'),
              sess.status === 'loading'
                ? h('div', { className: 'tk-note' }, '读会话清单…')
                : sess.items.slice(0, 12).map((s) =>
                    h(
                      'label',
                      { key: s.id, className: 'sg-pick' },
                      h('input', { type: 'checkbox', checked: pick.indexOf(s.id) >= 0, onChange: () => toggle(s.id) }),
                      h('span', { className: 'sg-pt' }, s.title || s.id.slice(0, 12)),
                      h('span', { className: 'sg-pw' }, (s.workspace || '') + ' · ' + Math.round((s.size || 0) / 1024) + 'KB'),
                    ),
                  ),
              h(
                'div',
                { className: 'tk-in' },
                h('button', { className: 'dsk-btn', disabled: busy, onClick: preview }, busy ? '…' : '看看这次会发什么'),
                h('span', { className: 'tk-note' }, '最多勾 3 个'),
              ),
              pv ? h('pre', { className: 'sg-pv' }, pv) : null,
            )
          : null,
      );
    }

    const SUGGEST_CSS =
      /* 「猜你喜欢」整块就是一根 .dsk-col，行是 .dsk-row：跟左边三列一模一样，只是内容来路不同 */
      /* basis 用 0 而不是 auto：auto 会按内容（十组需求两千多像素）去抢高度，把下面「我关注的」压没 */
      '.dsk-sug{flex:1 1 0;min-height:0}' +
      '.dsk-sug .dsk-ch{position:sticky;top:0;z-index:2;background:var(--dsk-card)}' +
      '.dsk-sug .sg-refresh{margin-left:6px;padding:1px 6px;font-size:calc(9px*var(--dsk-fs))}' +
      '.sg-basis{padding:4px 9px 3px;font-size:calc(9.2px*var(--dsk-fs));color:var(--dsk-dim);line-height:1.45}' +
      '.sg-need{display:flex;flex-direction:column}' +
      '.sg-nh{display:flex;align-items:baseline;gap:6px;padding:6px 9px 2px;margin-top:2px;' +
      '  border-top:1px solid rgba(128,128,128,.14)}' +
      '.sg-nh b{font-size:calc(10.6px*var(--dsk-fs));font-weight:700;flex:0 0 auto}' +
      '.sg-nh s{text-decoration:none;min-width:0;font-size:calc(9px*var(--dsk-fs));color:var(--dsk-dim);' +
      '  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.dsk-sug .sg-foot{padding:3px 9px 5px;font-size:calc(8.8px*var(--dsk-fs));color:var(--dsk-dim)}' +
      '.dsk-no{background:none;border:0;color:inherit;opacity:.4;cursor:pointer;font-size:calc(11px*var(--dsk-fs));' +
      '  line-height:1;padding:0 1px;margin-left:2px}' +
      '.dsk-no:hover{opacity:.95}' +
      '.sg-h{display:flex;align-items:baseline;gap:6px}' +
      '.sg-h b{font-size:13px}' +
      '.sg-sub{flex:1 1 auto;font-size:11px;opacity:.6}' +
      '.sg-basis{font-size:11px;opacity:.6}' +
      '.sg-body{overflow:auto;display:flex;flex-direction:column;gap:8px;min-height:0}' +
      '.sg-empty{font-size:12px;opacity:.6;padding:6px 0}' +
      '.sg-need{display:flex;flex-direction:column;gap:2px}' +
      '.sg-t{font-size:12px;font-weight:600}' +
      '.sg-w{font-size:11px;opacity:.6;line-height:1.35}' +
      '.sg-row{display:flex;align-items:center;gap:6px;font-size:12px;padding:1px 0}' +
      '.sg-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:inherit;text-decoration:none}' +
      '.sg-name:hover{text-decoration:underline}' +
      '.sg-star{font-size:11px;opacity:.6;margin-left:4px}' +
      '.sg-no{background:none;border:0;color:inherit;opacity:.45;cursor:pointer;font-size:12px;padding:0 2px}' +
      '.sg-no:hover{opacity:.9}' +
      '.sg-foot{font-size:10px;opacity:.45}' +
      '.dsk-scan .tk-col{gap:4px}' +
      '.sg-pick{display:flex;align-items:center;gap:6px;font-size:12px;padding:2px 0;cursor:pointer}' +
      '.sg-pt{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.sg-pw{font-size:11px;opacity:.55;white-space:nowrap}' +
      '.sg-pv{max-height:220px;overflow:auto;font-size:11px;line-height:1.4;white-space:pre-wrap;margin:0;padding:6px;border-radius:6px;background:rgba(128,128,128,.1)}';

    function useAllData(reloadKey, active) {
      const [st, setSt] = useState({ status: 'loading', gh: null, npm: null, fetchedAt: 0, hasToken: false, error: null });
      useEffect(() => {
        if (active === false) return undefined;
        const hit = allStore.get('all');
        if (!reloadKey && hit && Date.now() - hit.at < ALL_TTL_MS) {
          setSt(Object.assign({}, hit.body, { status: 'ready' }));
          return undefined;
        }
        let alive = true;
        setSt((s) => Object.assign({}, s, { status: s.gh || s.npm ? 'ready' : 'loading' }));
        fetch(ALL_URL + (reloadKey ? '?force=1' : ''))
          .then((r) => r.json())
          .then((j) => {
            if (!alive) return;
            if (!j || j.ok === false) {
              setSt((s) => ({ status: 'error', gh: s.gh, npm: s.npm, fetchedAt: s.fetchedAt, hasToken: s.hasToken, error: (j && j.error) || 'fail' }));
              return;
            }
            const body = {
              gh: j.github || null,
              npm: j.npm || null,
              fetchedAt: Number(j.fetchedAt) || 0,
              hasToken: !!j.hasToken,
              error: null,
            };
            allStore.set('all', { at: Date.now(), body });
            setSt(Object.assign({}, body, { status: 'ready' }));
          })
          .catch(() => {
            if (alive) setSt((s) => ({ status: 'error', gh: s.gh, npm: s.npm, fetchedAt: s.fetchedAt, hasToken: s.hasToken, error: 'network' }));
          });
        return () => {
          alive = false;
        };
      }, [reloadKey, active]);
      return st;
    }

    /* 下载量只补一次（宿主最多查 700 个包）；补到了就按真实下载量排，没补到退回相关度。 */
    const allDlStore = new Map();
    function useAllDl(active, hasNpm) {
      const [map, setMap] = useState(null);
      useEffect(() => {
        if (!active || !hasNpm) return undefined;
        const hit = allDlStore.get('dl');
        if (hit && Date.now() - hit.at < ALL_TTL_MS) {
          setMap(hit.map);
          return undefined;
        }
        let alive = true;
        fetch(ALL_DL_URL)
          .then((r) => r.json())
          .then((j) => {
            if (!alive || !j || j.ok === false) return;
            const m = j.map || {};
            allDlStore.set('dl', { at: Date.now(), map: m });
            setMap(m);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, [active, hasNpm]);
      return map;
    }

    /** 归一键：GitHub 行是 owner/repo；npm 行优先用它映射到的仓库，没有仓库就只有包名（进不了「两边都有」）。 */
    function allKeyOf(row) {
      if (!row) return '';
      const fn = String(row.fullName || '').trim().toLowerCase();
      if (fn.includes('/')) return fn.replace(/\.git$/, '');
      const m = String(row.repoUrl || '').match(/github\.com\/([^/]+)\/([^/?#]+)/i);
      if (m) return (m[1] + '/' + m[2]).toLowerCase().replace(/\.git$/, '');
      return '';
    }

    /** 全量合并屏的数据：两边按 owner/repo 归一，三桶各带角标 G / G∩N / N。
     *  冲突时元数据（星数、更新时间、简介）取 GitHub，包名与安装命令取 npm。 */
    function mergeAll(ghItems, npmItems, terms, opts) {
      const t = Array.isArray(terms) && terms.length ? terms : null;
      const dl = (opts && opts.dl) || null;
      /* 官方仓库单独在底部一张卡里，任何列都不该再混进来 */
      const ghRows = (Array.isArray(ghItems) ? ghItems : [])
        .map((r) => denseRow(r))
        .filter(Boolean)
        .filter((r) => looksLikeDshPlugin(r))
        .filter((r) => !isOfficialRow(r));
      const npmRows = (Array.isArray(npmItems) ? npmItems : [])
        .map((p) => (p && p.fullName ? p : denseRow(p) || p))
        .filter((p) => p && p.fullName)
        .filter((p) => !isOfficialRow(p));
      const passGh = (r) => !t || matchScore(r, t) > 0;
      const passNpm = (p) => !t || matchScore(p, t) >= 0.35;

      const ghBy = new Map();
      for (const r of ghRows) {
        const k = allKeyOf(r);
        if (k && !ghBy.has(k)) ghBy.set(k, r);
      }

      const both = [];
      const npmOnly = [];
      const npmKeys = new Set();
      for (const p of npmRows) {
        if (!passNpm(p)) continue;
        const k = allKeyOf(p);
        if (k) npmKeys.add(k);
        const dls = Number((dl && dl[p.name]) || p.downloads) || 0;
        const g = k ? ghBy.get(k) : null;
        if (g) {
          both.push(
            Object.assign({}, g, {
              name: p.name || '',
              displayName: p.name || p.displayName || g.fullName,
              npmUrl: p.npmUrl || '',
              downloads: dls,
              date: p.date || '',
              relevance: p.relevance || 0,
              description: p.description || g.description,
              badge: 'G∩N',
              source: 'both',
            }),
          );
        } else {
          /* npm 行没有 url：优先指回它的仓库，没有仓库就指 npm 包页 */
          npmOnly.push(
            Object.assign({}, p, {
              url: p.repoUrl || p.npmUrl || (p.name ? 'https://www.npmjs.com/package/' + p.name : ''),
              downloads: dls,
              badge: 'N',
            }),
          );
        }
      }

      const ghOnly = [];
      for (const r of ghRows) {
        const k = allKeyOf(r);
        if (k && npmKeys.has(k)) continue;
        if (!passGh(r)) continue;
        ghOnly.push(Object.assign({}, r, { badge: 'G' }));
      }

      const byStars = (a, b) => (b.stars || 0) - (a.stars || 0);
      const dlv = (p) => Number(p.downloads) || 0;
      const anyDl = npmOnly.some((p) => dlv(p) > 0);
      const byDl = (a, b) => dlv(b) - dlv(a);
      const byDate = (a, b) => String(b.date || b.pushedAt || '').localeCompare(String(a.date || a.pushedAt || ''));
      return {
        ghTotal: ghRows.length,
        npmTotal: npmRows.length,
        both: both.sort(byStars),
        ghOnly: ghOnly.sort(byStars),
        npmOnly: npmOnly.sort(anyDl ? byDl : byDate),
        bothCount: both.length,
        ghOnlyCount: ghOnly.length,
        npmOnlyCount: npmOnly.length,
      };
    }

    /** 搜索先吃本地全量：合并后的三桶按匹配度排，命中就画，不用等远端。 */
    function allHits(merged, terms, limit) {
      const t = Array.isArray(terms) ? terms : [];
      const rows = [].concat(
        (merged && merged.both) || [],
        (merged && merged.ghOnly) || [],
        (merged && merged.npmOnly) || [],
      );
      if (!t.length) return rows.slice(0, limit || 60);
      const scored = [];
      for (const r of rows) {
        const s = matchScore(r, t) || 0;
        if (s > 0) scored.push({ r, s });
      }
      scored.sort((a, b) => b.s - a.s || (b.r.stars || 0) - (a.r.stars || 0));
      return scored.slice(0, limit || 60).map((x) => x.r);
    }

    /** 搜索屏只用一列：一屏 15 条，所以本地命中先让 15 条打头，GitHub 全站紧接着，
     *  本地剩下的再排在后面——否则一个宽词本地命中几十条，全站那几条要给点七八次「再加载」才看得到。
     *  按 owner/repo 去重（本地优先）。每行带 srcTag（local / github），行上照旧有 G / G∩N / N 和「非插件」角标。 */
    function searchFeed(localRows, remoteRows) {
      const seen = new Set();
      const out = [];
      const take = (list, srcTag) => {
        for (const r of list || []) {
          if (!r) continue;
          const k = String(allKeyOf(r) || r.fullName || r.name || '').toLowerCase();
          if (!k || seen.has(k)) continue;
          seen.add(k);
          out.push(Object.assign({}, r, { srcTag }));
        }
      };
      const tl = localRows || [];
      take(tl.slice(0, A_STEP), 'local');
      take(remoteRows, 'github');
      take(tl.slice(A_STEP), 'local');
      return out;
    }

    function hhmm(ts) {
      const n = Number(ts) || 0;
      if (!n) return '—';
      const d = new Date(n > 1e12 ? n : n * 1000);
      return (
        String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
      );
    }
    function agoHours(at) {
      const n = Number(at) || 0;
      if (!n) return '';
      const hrs = (Date.now() - n) / 3600000;
      if (hrs < 1) return '刚刚';
      if (hrs < 24) return Math.round(hrs) + ' 小时前';
      return Math.round(hrs / 24) + ' 天前';
    }
    /** 「数据截至 11-19 14:30 · 6 小时前」——所有视图共用一句，口径统一。 */
    function allStamp(at) {
      const n = Number(at) || 0;
      if (!n) return '';
      return '数据截至 ' + hhmm(n) + ' · ' + agoHours(n);
    }

    /* 咨询页：整块面板切页用（不进 dsk-main 的三列网格） */
    const CONSULT_CSS = `
      .dsk-consult{display:flex;flex-direction:column;gap:8px;flex:1 1 auto;min-height:0;overflow:auto;padding:2px 2px 8px;}
      .dsk-consult-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;}
      .dsk-back{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;
        padding:2px 10px;cursor:pointer;font:inherit;font-size:12px;}
      .dsk-back:hover{border-color:currentColor;}
      .dsk-consult-t{font-weight:600;}
      .dsk-consult-s{opacity:.6;}
      .dsk-consult .fr-askcol{flex:1 1 auto;min-height:0;border:1px solid rgba(128,128,128,.28);border-radius:8px;}
      .dsk-consult .fr-ask-b{min-height:0;}
      .dsk-consult .fr-ask-ta{min-height:96px;}
      .dsk-consult .fr-ans{max-height:none;overflow:auto;}
      .dsk-askhint{margin-top:6px;font-size:11px;opacity:.62;}
      .dsk-askhint button{border:0;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font:inherit;font-size:11px;padding:0 2px;}
    `;

    const ALL_CSS = `
.dsk-sb{font-style:normal;font-size:calc(8.4px*var(--dsk-fs));font-weight:700;letter-spacing:.04em;
  padding:0 3px;margin-left:4px;border-radius:3px;border:1px solid currentColor;opacity:.5;vertical-align:1px}
.dsk-row .t .dsk-sb{opacity:.62}
.dsk-row .t .dsk-sb.is-soft{opacity:.34;border-style:dashed;font-weight:600}
.dsk-row .t .dsk-sb.is-src{opacity:.5;border-style:dotted;font-weight:600;letter-spacing:.02em}
.dsk-more{display:block;width:100%;margin:4px 0 2px;padding:3px 0;border:1px dashed rgba(128,128,128,.4);
  border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:calc(9.8px*var(--dsk-fs));
  opacity:.7;cursor:pointer}
.dsk-more:hover{opacity:1;background:rgba(128,128,128,.1)}
.dsk-more-end{padding:3px 0 2px;text-align:center;font-size:calc(9px*var(--dsk-fs));color:var(--dsk-dim);opacity:.72}
.dsk-token{margin:0 2px;padding:6px 8px;border:1px solid rgba(128,128,128,.26);border-radius:8px;
  display:flex;flex-direction:column;gap:4px;background:rgba(128,128,128,.05)}
.dsk-token .tk-h{display:flex;align-items:baseline;gap:8px;font-size:calc(10.4px*var(--dsk-fs))}
.dsk-token .tk-h b{font-weight:600}
.dsk-token .tk-s{opacity:.7;font-size:calc(9.4px*var(--dsk-fs))}
.dsk-token .tk-h .dsk-btn{margin-left:auto}
.dsk-token .tk-r{font-size:calc(9.2px*var(--dsk-fs));opacity:.62}
.dsk-token .tk-in{display:flex;gap:6px;align-items:center}
.dsk-token .tk-in input{flex:1;min-width:0;font:inherit;font-size:calc(10.2px*var(--dsk-fs));padding:2px 6px;
  border:1px solid rgba(128,128,128,.35);border-radius:5px;background:transparent;color:inherit;outline:none}
.dsk-token .tk-note{font-size:calc(9.4px*var(--dsk-fs));opacity:.8}
.dsk-ln{display:inline-flex;gap:2px;margin-left:5px;vertical-align:1px}
.dsk-lk{display:inline-block;padding:0 2px;border:1px solid currentColor;border-radius:3px;
  font-size:calc(8.2px*var(--dsk-fs));line-height:1.35;opacity:.42;text-decoration:none;color:inherit}
.dsk-lk:hover{opacity:.9;background:rgba(128,128,128,.14)}
`;

    /** 「显示到第 n 条」的纯逻辑：一次 15 条，到底就 more=false、left=0。
     *  数据一直在内存里，翻页只是改 n，不复制行、不重建索引。 */
    function pageOf(rows, shown) {
      const list = rows || [];
      const n = Math.max(A_STEP, Math.min(Number(shown) || A_STEP, list.length));
      return { vis: list.slice(0, n), left: Math.max(0, list.length - n), more: list.length > n };
    }

    /** 全量列：行都在内存里，但只画 shown 条；点一次 +15，到底明确说「没有更多了」。 */
    function AllCol(props) {
      const rows = props.rows || [];
      const [shown, setShown] = useState(A_STEP);
      useEffect(() => {
        setShown(A_STEP);
      }, [rows]);
      const page = pageOf(rows, shown);
      const vis = page.vis;
      return h(
        'section',
        { className: 'dsk-col' },
        h(
          'div',
          { className: 'dsk-ch' },
          h('h2', null, props.title),
          props.kicker ? h('span', { className: 'k' }, props.kicker) : null,
          h('span', { className: 'c' }, props.hint || String(rows.length)),
        ),
        h(
          'div',
          { className: 'dsk-body' },
          vis.length
            ? vis.map((p, i) =>
                h(DenseRowView, {
                  key: String(p.fullName || p.name) + ':' + i,
                  p,
                  idx: i,
                  via: props.via,
                  metric: props.metric(p),
                  zh: props.zh,
                  watched: props.watched,
                  onWatch: props.onWatch,
                }),
              )
            : h('div', { className: 'dsk-empty' }, props.empty || '这一栏暂时没有内容。'),
          vis.length
            ? page.more
              ? h('button', { className: 'dsk-more', onClick: () => setShown((n) => n + A_STEP) }, '再加载 ' + A_STEP + ' 条（还剩 ' + page.left + '）')
              : h('div', { className: 'dsk-more-end' }, '没有更多了')
            : null,
        ),
      );
    }

    /* ───────── ⚙ 里的 GitHub 令牌框：存宿主，前端只看「已配置/未配置」 ───────── */
    const TOKEN_URL = '/api/daily-consult.token';
    const TOKEN_ERR = {
      bad_format: '格式不对：GitHub 令牌是 20 位以上的字母数字串（ghp_… / github_pat_…）',
      bad_token: 'GitHub 不认这个令牌（401），可能已过期或被撤销',
      network: '连不上 api.github.com，检查网络后再试',
      fail: '宿主没有回话，稍后再试',
    };

    function TokenBox(props) {
      const [st, setSt] = useState({ status: 'loading', configured: false, source: '', login: '', hint: '', env: false, rate: null });
      const [val, setVal] = useState('');
      const [note, setNote] = useState('');
      const [busy, setBusy] = useState(false);
      const [open, setOpen] = useState(false);

      const absorb = (j, done) => {
        if (!j) {
          setNote(TOKEN_ERR.fail);
          return false;
        }
        if (j.ok === false) {
          setNote(TOKEN_ERR[j.error] || '失败：' + j.error);
          return false;
        }
        const probe = j.probe && j.probe.ok ? j.probe : null;
        setSt((s) => ({
          status: 'ready',
          configured: !!j.configured,
          source: j.source || '',
          login: j.login || (probe && probe.login) || '',
          hint: j.hint || '',
          env: !!j.env,
          rate: j.rate || probe || s.rate,
        }));
        if (done) setNote(done);
        return true;
      };

      const ask = (withRate) => {
        fetch(TOKEN_URL + (withRate ? '?rate=1' : ''))
          .then((r) => r.json())
          .then((j) => absorb(j, ''))
          .catch(() => setNote(TOKEN_ERR.network));
      };

      useEffect(() => {
        ask(true);
      }, []);

      const post = (action) => {
        setBusy(true);
        setNote(action === 'save' ? '正在向 GitHub 校验…' : action === 'test' ? '正在校验…' : '');
        fetch(TOKEN_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, token: val.trim() }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            const ok = absorb(
              j,
              action === 'save' ? '已保存；下次抓取带令牌（搜索 30 次/分，每个查询可翻到 1000 条）' : action === 'test' ? '令牌可用' : '已清除，回到未登录状态',
            );
            if (ok && action !== 'test') {
              setVal('');
              if (props.onChange) props.onChange(j);
            }
          })
          .catch(() => {
            setBusy(false);
            setNote(TOKEN_ERR.network);
          });
      };

      const rate = st.rate && st.rate.ok ? st.rate : null;
      const who = st.configured
        ? '已配置 · ' + (st.login || (st.hint ? '尾号 ' + st.hint : '令牌')) + (st.source === 'env' ? '（来自环境变量）' : '')
        : '未配置';
      return h(
        'div',
        { className: 'dsk-token' },
        h(
          'div',
          { className: 'tk-h' },
          h('b', null, 'GitHub 令牌'),
          h('span', { className: 'tk-s' }, st.status === 'loading' ? '读取中…' : who),
          h('button', { className: 'dsk-btn', onClick: () => setOpen(!open) }, open ? '收起' : st.configured ? '更换' : '填写'),
        ),
        h(
          'div',
          { className: 'tk-r' },
          rate
            ? '搜索额度剩 ' + rate.search.remaining + '/' + rate.search.limit + ' 次/分 · ' + hhmm(rate.search.resetAt) + ' 重置'
            : st.configured
              ? '额度查询中…'
              : '未登录：搜索 10 次/分，每个查询最多只能拿到 1000 条里的前 400 条',
        ),
        open
          ? h(
              'div',
              { className: 'tk-in' },
              h('input', {
                type: 'password',
                value: val,
                placeholder: 'ghp_… 或 github_pat_…',
                spellCheck: false,
                onChange: (e) => setVal(e.target.value),
              }),
              h('button', { className: 'dsk-btn', disabled: busy || !val.trim(), onClick: () => post('save') }, busy ? '…' : '保存'),
              h('button', { className: 'dsk-btn', disabled: busy, onClick: () => post('test') }, '测试'),
              st.configured ? h('button', { className: 'dsk-btn', disabled: busy, onClick: () => post('clear') }, '清除') : null,
            )
          : null,
        note ? h('div', { className: 'tk-note' }, note) : null,
      );
    }



    /* ───────────────────────── 搜索框 ───────────────────────── */
    /* 三个版式的配色差很多（深色/浅色/骨架），所以这里只用 currentColor 和半透明线，不写死颜色 */
    const SB_WRAP = { display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 12px 6px', borderBottom: '1px solid rgba(128,128,128,.28)', flex: '0 0 auto' };
    const SB_ROW = { display: 'flex', alignItems: 'center', gap: 8, border: '1px solid rgba(128,128,128,.32)', borderRadius: 8, padding: '5px 9px', background: 'transparent' };
    const SB_ICON = { fontSize: 14, opacity: 0.5, lineHeight: 1 };
    const SB_INPUT = { flex: 1, border: 'none', outline: 'none', background: 'transparent', fontSize: 13, color: 'inherit', fontFamily: 'inherit' };
    const SB_CLEAR = { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 16, lineHeight: 1, opacity: 0.6, color: 'inherit', padding: 0 };
    const SB_CHIPS = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11, opacity: 0.75 };
    const SB_CHIP = { border: '1px solid rgba(128,128,128,.35)', background: 'transparent', color: 'inherit', borderRadius: 999, padding: '1px 8px', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', opacity: 0.9 };
    const SB_HINT = { opacity: 0.6, marginRight: 2 };
    const SB_ASK = {
      border: '1px solid currentColor',
      background: 'transparent',
      color: 'inherit',
      borderRadius: 999,
      padding: '1px 9px',
      cursor: 'pointer',
      fontSize: 11,
      fontFamily: 'inherit',
    };
    const SB_CAT = { border: '1px solid rgba(128,128,128,.28)', background: 'transparent', color: 'inherit', borderRadius: 6, padding: '0 7px', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', lineHeight: '18px', opacity: 0.85 };
    const SB_CAT_ON = { border: '1px solid rgba(128,128,128,.6)', background: 'rgba(128,128,128,.14)', color: 'inherit', borderRadius: 6, padding: '0 7px', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', lineHeight: '18px', fontWeight: 600 };
    const SB_ALL = { border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 11, fontFamily: 'inherit', opacity: 0.6, padding: 0 };
    const SB_CATBOX = { display: 'flex', flexWrap: 'wrap', gap: 5, maxHeight: 104, overflowY: 'auto', paddingTop: 2 };

    function SearchBar() {
      const q = useSearchQuery();
      const sc = useScene();
      const terms = useMemo(() => searchTerms(q), [q]);
      const own = q.trim().toLowerCase();
      const askLike = looksLikeQuestion(q);
      const chips = terms.filter((t) => String(t.w).toLowerCase() !== own).slice(0, 8);
      const [openAll, setOpenAll] = useState(false);
      const cur = sceneById(sc);
      const primary = SCENE_PRIMARY.map(sceneById).filter(Boolean);
      const catBtn = (g, isOn) =>
        h(
          'button',
          {
            key: g.id,
            onClick: () => {
              const next = isOn ? '' : g.id;
              setSearchQuery('');
              setScene(next);
            },
            style: isOn ? SB_CAT_ON : SB_CAT,
            title: '这类插件：' + g.core.slice(0, 6).join('、'),
          },
          g.label,
        );
      return h(
        'div',
        { style: SB_WRAP },
        h(
          'div',
          { style: SB_ROW },
          h('span', { style: SB_ICON, 'aria-hidden': 'true' }, '⌕'),
          h('input', {
            value: q,
            onChange: (e) => {
              setScene('');
              setSearchQuery(e.target.value);
            },
            placeholder: '搜插件：名字、用途、关键词…  试试「翻译」「壁纸」「书籍」',
            spellCheck: false,
            style: SB_INPUT,
            'aria-label': '搜索插件',
          }),
          q
            ? h('button', { onClick: () => setSearchQuery(''), style: SB_CLEAR, title: '清空' }, '×')
            : null,
        ),
        /* 分类行：不知道搜什么的时候点这个，比自己猜关键词靠得住。
           已经在打字了就把这行让出去——这时用户显然知道要找什么。 */
        q.trim()
          ? null
          : h(
              'div',
              { style: SB_CHIPS },
              cur
                ? h(
                    'span',
                    null,
                    '正在看 ',
                    h('b', null, cur.label),
                    h(
                      'button',
                      { onClick: () => setScene(''), style: SB_CLEAR, title: '取消分类', 'aria-label': '取消分类' },
                      ' ×',
                    ),
                  )
                : h('span', { style: SB_HINT }, '不知道怎么搜？'),
              cur ? null : primary.map((g) => catBtn(g, false)),
              cur
                ? null
                : h(
                    'button',
                    { onClick: () => setOpenAll(!openAll), style: SB_ALL, 'aria-expanded': openAll ? 'true' : 'false' },
                    openAll ? '收起 ‹' : '全部分类 ›',
                  ),
            ),
        openAll && !cur && !q.trim()
          ? h(
              'div',
              { style: SB_CATBOX },
              LEXICON.map((g) => catBtn(g, false)),
            )
          : null,
        chips.length
          ? h(
              'div',
              { style: SB_CHIPS },
              h('span', null, '相关词'),
              chips.map((t) =>
                h(
                  'button',
                  { key: t.w, onClick: () => setSearchQuery(t.w), style: SB_CHIP, title: '按这个词再搜一次' },
                  String(t.w),
                ),
              ),
            )
          : null,
        /* 咨询并入搜索框：输入像问题/链接时，先给一个「问出去」的按钮；
           没在打字时给一排常用问法。点下去只切页，不自动发送，字还能改。 */
        h(
          'div',
          { style: SB_CHIPS },
          askLike
            ? h(
                'button',
                {
                  key: 'ask',
                  onClick: () => setConsult(true, q),
                  style: SB_ASK,
                  title: '把这句话交给模型推演（不会自动发送）',
                },
                '问模型：' + (q.length > 16 ? q.slice(0, 16) + '…' : q),
              )
            : h(
                'span',
                null,
                h('span', { style: SB_HINT }, '问模型'),
                CONSULT_QUICK.map((t) =>
                  h('button', { key: t, onClick: () => setConsult(true, t), style: SB_CHIP, title: '问模型：' + t }, t),
                ),
              ),
        ),
      );
    }

    /**
     * 把"本机已装了什么"和"榜单里这个仓库的元数据"拼到问题前面。
     * 为什么是客户端拼：宿主半只收一个 question 字符串，拼在这里不用多开端点，
     * 而且用户能一眼看到自己问的到底是哪句话（前后用【问题】分开）。
     * 用户手动贴 README 时，这段前置信息也不影响模型读原文。
     * 第四参数 hits：外面已经解析好的候选（榜单 + GitHub 搜索），优先用它，免得重复查。
     */
    function buildConsultQuestion(question, ctx, hits) {
      const q = String(question == null ? '' : question).trim();
      if (!q) return q;
      const lines = [];
      const resolved = [];

      const inst = (ctx && ctx.installed) || [];
      if (inst.length) {
        const names = inst.slice(0, 200).map((n) => String(n)).filter(Boolean);
        if (names.length) {
          lines.push(
            '【本机已装】' + names.join(', ') + (inst.length > names.length ? ' …（共 ' + inst.length + ' 个）' : ''),
          );
        }
      }

      /* 只有带 - . _ 的 ASCII 片段才当成仓库名，中文句子和普通英文词不硬套 */
      const repoish = repoWords(q).some((w) => /[-._]/.test(w));

      /* 1) 已经在问题里写了 owner/repo 的，按它查榜单 */
      const ref = parseRepoRef(q);
      let found = null;
      if (ref && ctx && ctx.registry && Array.isArray(ctx.registry.plugins)) {
        const want = (ref.owner + '/' + ref.repo).toLowerCase();
        found = ctx.registry.plugins.find((p) => String(p.fullName || '').toLowerCase() === want) || null;
      }
      if (found) {
        const bits = [];
        if (found.stars) bits.push('★' + fmtStars(found.stars));
        if (found.language) bits.push(String(found.language));
        if (found.license) bits.push(String(found.license));
        const d = Math.round(daysBetween(found.pushedAt) || 0);
        bits.push(d <= 0 ? '今天更新' : d + ' 天前更新');
        lines.push('【榜单信息】' + found.fullName + ' · ' + bits.join(' · '));
        const zh = ctx.introOf ? ctx.introOf(found) : null;
        if (zh && zh.one) lines.push('【中文简介】' + zh.one);
        resolved.push(found);
      }

      /* 1.5) 榜单里没有，但用户给了明确的 owner/repo：直接用 GitHub 接口要这一条的真实数据 */
      if (!found && ref) {
        const remote = hits && hits.remote;
        if (remote) {
          const bits = [];
          if (remote.stars) bits.push('★' + fmtStars(remote.stars));
          if (remote.language) bits.push(String(remote.language));
          if (remote.license) bits.push(String(remote.license));
          if (remote.pushedAt) {
            const dd = Math.round(daysBetween(remote.pushedAt) || 0);
            bits.push(dd <= 0 ? '今天更新' : dd + ' 天前更新');
          }
          lines.push('【GitHub 仓库信息】' + remote.fullName + ' · ' + bits.join(' · '));
          if (remote.desc) lines.push('【仓库描述】' + String(remote.desc).slice(0, 300));
          if (remote.topics && remote.topics.length) lines.push('【仓库标签】' + remote.topics.slice(0, 8).join(', '));
          lines.push(
            '【匹配结论】用户给的 ' +
              ref.owner +
              '/' +
              ref.repo +
              ' 就是上面这个仓库（不在 DSH 插件榜单里）。请按它自己的真实用途回答：是什么、能拿来干什么、对用户有没有用；如果它和 DSH 插件没关系，不要硬套插件框架，也不要因为它"不在榜单里"就说不知道。',
          );
          resolved.push(remote);
        } else if (hits && hits.missing) {
          lines.push(
            '【匹配结论】GitHub 上查不到 ' + hits.missing + '（接口返回 404）。请照实说这个链接可能写错了、仓库不存在或已转为私有，不要猜内容。',
          );
        }
      }

      /* 2) 没写成 owner/repo（或者榜单里没有）时，用候选把名字钉住 */
      let exact = [];
      let near = [];
      let mine = { exact: [], near: [], tokens: [] };
      if (!found && !(hits && hits.remote)) {
        mine = findCandidates(q, ctx && ctx.registry);
        const given = hits && Array.isArray(hits.exact) ? hits.exact : [];
        exact = (mine.exact.length ? mine.exact : given).slice(0, 5);
        near = (mine.near.length ? mine.near : hits && Array.isArray(hits.near) ? hits.near : []).slice(0, 5);
        const pool = exact.length ? exact : near;
        if (pool.length) {
          if (exact.length) {
            lines.push(
              '【候选仓库】用户只给了名字，下面是按名字匹配到的仓库（GitHub 仓库名的 owner 部分不能省，名字本身不区分大小写）：',
            );
          } else {
            lines.push(
              '【候选仓库】用户给的是片段或关键词，不是完整仓库名。下面是榜单里名字/描述/标签能对上的仓库，已按相关度排序（不一定准确，也可能一个都不对）：',
            );
          }
          for (const p of pool) {
            const d = String(p.description || '').replace(/\s+/g, ' ').trim();
            lines.push('- ' + candidateLine(p) + (d ? ' — ' + d.slice(0, 90) : ''));
          }
          const first = pool[0];
          const zh = ctx && ctx.introOf ? ctx.introOf(first) : null;
          if (zh && zh.one) lines.push('【中文简介】' + zh.one);
          if (exact.length === 1) {
            lines.push(
              '【匹配结论】按名字只匹配到 ' +
                exact[0].fullName +
                ' 这一个仓库，如果用户问的就是它，直接按它回答，开头用一句话说明"你说的 ' +
                (repoWords(q)[0] || '') +
                ' 应该是 ' +
                exact[0].fullName +
                '"；如果明显不是，就说没匹配上。',
            );
            resolved.push(exact[0]);
          } else {
            if (exact.length) {
              lines.push(
                '【匹配结论】匹配到多个同名或相近的仓库，先让用户确认是哪一个，不要随便挑一个当答案；可以顺带说各自是干什么的。',
              );
            } else {
              lines.push(
                '【匹配结论】没有任何仓库名和"' +
                  (mine.tokens[0] || q) +
                  '"完全相同，上面的候选只是相关。请这样处理：如果第一个明显就是他要找的（例如他说的用途正好对上，像"逆向"对上 reverse），就直接按它回答，开头一句说明"你说的 ' +
                  (mine.tokens[0] || q) +
                  ' 我判断是 ' +
                  pool[0].fullName +
                  '"；如果前两个都像，就把它们各自的用途摆出来让他选；如果一个都不像，就说没找到，让他补英文全名或 owner/repo。不要编内容。',
              );
            }
          }
        } else if ((repoish || (mine.tokens && mine.tokens.length)) && !(hits && (hits.remote || hits.missing))) {
          const longest = (mine.tokens || []).reduce((n, w) => Math.max(n, String(w).length), 0);
          if (longest > 0 && longest <= 2) {
            lines.push(
              '【匹配结论】用户给的关键词只有 ' +
                longest +
                ' 个字符，太短了，榜单里没法可靠地定位。请直接说"这个词太短，搜不出来"，并请他把看到的名字多给几个字母（或者把网页上的链接/完整仓库名发过来）。不要猜。',
            );
          } else {
            lines.push(
              '【匹配结论】榜单和 GitHub 搜索都没匹配到这个关键词。请直接说"没找到"，并请用户补一点信息：多给几个字母的片段、英文全名，或者 GitHub 上的 owner/repo；如果他只记得中文用途，可以按用途再帮他找。不要猜内容。',
            );
          }
        }
      }

      if (!lines.length) return q;
      const head = lines.join('\n');
      const tail = '\n\n【问题】\n' + q;
      return head + tail;
    }

    /* ─────────────────── 插件动态：跟踪已装插件的变化 ─────────────────── */

    const WATCH_URL = '/api/daily-consult.watch';
    const WATCH_EDIT_URL = '/api/daily-consult.watch.edit';
    const WATCH_ACK_URL = '/api/daily-consult.watch.ack';
    const WATCH_LOG_URL = '/api/daily-consult.watch.log';

    /* 「我关注的 / 我安装的」两个页签，选过的记在本机，四个视图共用一个选择 */
    const WATCH_TAB_KEY = 'ddp.watchTab';
    let watchTab = (() => {
      try {
        return window.localStorage.getItem(WATCH_TAB_KEY) === 'installed' ? 'installed' : 'watch';
      } catch (e) {
        return 'watch';
      }
    })();
    const watchTabSubs = new Set();
    function setWatchTab(v) {
      const next = v === 'installed' ? 'installed' : 'watch';
      if (next === watchTab) return;
      watchTab = next;
      try {
        window.localStorage.setItem(WATCH_TAB_KEY, next);
      } catch (e) {
        /* 存不了就这一窗里生效 */
      }
      watchTabSubs.forEach((fn) => fn());
    }
    function useWatchTab() {
      const [, force] = useState(0);
      useEffect(() => {
        const fn = () => force((x) => x + 1);
        watchTabSubs.add(fn);
        return () => {
          watchTabSubs.delete(fn);
        };
      }, []);
      return watchTab;
    }

    /** 窗口标题上的未读角标：有变化就写 (3) xxx，切到动态页就清掉。*/
    const titleBadge = {
      n: 0,
      obs: null,
      apply() {
        const base = String(document.title || '').replace(/^\(\d+\+?\)\s*/, '');
        const next = this.n > 0 ? '(' + (this.n > 99 ? '99+' : this.n) + ') ' + base : base;
        if (document.title !== next) document.title = next;
      },
      set(n) { this.n = n || 0; this.apply(); },
      watch() {
        if (this.obs || typeof MutationObserver === 'undefined') return;
        const t = document.querySelector('title');
        if (!t) return;
        this.obs = new MutationObserver(() => this.apply());
        this.obs.observe(t, { childList: true, characterData: true, subtree: true });
      },
    };

    function versionCmpLocal(a, b) {
      const pa = String(a || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
      const pb = String(b || '0').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d > 0 ? 1 : -1;
      }
      return 0;
    }

    function ensureWatchCss() {
      if (typeof document === 'undefined' || document.getElementById('ddp-css-watch')) return;
      const css = [
        '.ddp-tabs { flex:0 0 auto; display:flex; gap:6px; padding:0 24px 6px; border-bottom:1px solid var(--ddp-line, rgba(255,255,255,.09)); }',
        '.ddp-tab { appearance:none; border:0; background:transparent; color:var(--ddp-dim, #9aa0a8); font:inherit; font-size:13px; padding:6px 10px; border-radius:6px 6px 0 0; cursor:pointer; position:relative; }',
        '.ddp-tab:hover { color:var(--ddp-ink, #e9eaec); background:rgba(255,255,255,.04); }',
        '.ddp-tab.is-on { color:var(--ddp-ink, #e9eaec); background:rgba(255,255,255,.07); box-shadow:inset 0 -2px 0 var(--ddp-accent, #e8b23a); }',
        '.ddp-tab-n { display:inline-block; min-width:16px; margin-left:6px; padding:0 4px; border-radius:8px; background:var(--ddp-accent, #e8b23a); color:#1a1a1a; font-size:11px; line-height:16px; text-align:center; font-style:normal; }',
        '.ddp-watch { flex:1 1 0; min-height:0; overflow:auto; padding:10px 24px 0; }',
        '.ddp-watch-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:2px 0 8px; color:var(--ddp-dim, #9aa0a8); font-size:12px; }',
        '.ddp-watch-changes { display:flex; flex-direction:column; gap:4px; margin-bottom:10px; padding:8px 10px; border:1px solid rgba(232,178,58,.35); border-radius:8px; background:rgba(232,178,58,.07); }',
        '.ddp-watch-change { font-size:12.5px; color:var(--ddp-ink, #e9eaec); }',
        '.ddp-watch-change b { color:var(--ddp-accent, #e8b23a); font-weight:600; margin-right:8px; }',
        '.ddp-watch-list { display:flex; flex-direction:column; gap:2px; padding-bottom:12px; }',
        '.ddp-watch-row { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:7px 2px; border-bottom:1px solid rgba(255,255,255,.055); }',
        '.ddp-watch-row:last-child { border-bottom:0; }',
        '.ddp-watch-main { min-width:0; }',
        '.ddp-watch-name { font-size:13.5px; color:var(--ddp-ink, #e9eaec); display:flex; align-items:baseline; gap:8px; }',
        '.ddp-watch-name a { color:inherit; text-decoration:none; border-bottom:1px dotted rgba(255,255,255,.25); }',
        '.ddp-watch-name a:hover { color:var(--ddp-accent, #e8b23a); }',
        '.ddp-watch-repo { font-style:normal; font-size:11.5px; color:var(--ddp-dim, #9aa0a8); }',
        '.ddp-watch-desc { font-size:12px; color:var(--ddp-dim, #9aa0a8); margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:64ch; }',
        '.ddp-watch-side { flex:0 0 auto; display:flex; align-items:center; gap:10px; font-size:12px; color:var(--ddp-dim, #9aa0a8); }',
        '.ddp-watch-ver i { font-style:normal; color:var(--ddp-accent, #e8b23a); }',
        '.ddp-watch-star { color:var(--ddp-accent, #e8b23a); }',
        '.ddp-tag-warn { color:#ffb4a2; border-color:rgba(255,120,90,.45); }',
        '.ddp-watch-warn { font-style:normal; color:#ffb4a2; }',
        '.ddp-watched { flex:0 0 auto; margin:2px 0 10px; padding:10px 12px; border:1px solid rgba(255,255,255,.09); border-radius:10px; background:rgba(255,255,255,.025); }',
        '.ddp-watched-head { display:flex; align-items:baseline; gap:10px; margin-bottom:8px; }',
        '.ddp-watched-head b { font-size:13.5px; color:var(--ddp-ink, #e9eaec); }',
        '.ddp-watched-sub { font-size:11.5px; color:var(--ddp-dim, #9aa0a8); }',
        '.ddp-watched-add { display:flex; gap:8px; margin-bottom:8px; }',
        '.ddp-watched-input { flex:1 1 auto; min-width:0; padding:6px 9px; font:inherit; font-size:12.5px; color:var(--ddp-ink, #e9eaec); background:rgba(0,0,0,.28); border:1px solid rgba(255,255,255,.12); border-radius:7px; outline:none; }',
        '.ddp-watched-input:focus { border-color:rgba(232,178,58,.55); }',
        '.ddp-watched-list { display:flex; flex-direction:column; gap:2px; }',
        '.ddp-watched-row { display:flex; align-items:center; gap:10px; padding:6px 0; border-top:1px solid rgba(255,255,255,.055); }',
        '.ddp-watched-main { min-width:0; flex:1 1 auto; }',
        '.ddp-kind { flex:0 0 auto; min-width:34px; text-align:center; font-size:11px; padding:1px 6px; border-radius:999px; border:1px solid rgba(232,178,58,.45); color:var(--ddp-accent, #e8b23a); }',
        '.ddp-watched-del { appearance:none; border:0; background:transparent; color:var(--ddp-dim, #9aa0a8); font-size:15px; line-height:1; cursor:pointer; padding:2px 4px; border-radius:4px; }',
        '.ddp-watched-del:hover { color:#ff8a70; background:rgba(255,120,90,.12); }',
        '.ddp-watched-empty { font-size:12px; color:var(--ddp-dim, #9aa0a8); }',
        '.ddp-up-count { font-style:normal; font-size:11px; padding:1px 7px; border-radius:9px; background:rgba(232,178,58,.16); color:var(--ddp-accent, #e8b23a); border:1px solid rgba(232,178,58,.4); }',
        '.ddp-up-badge { font-style:normal; font-size:10.5px; padding:0 5px; border-radius:7px; border:1px solid rgba(232,178,58,.45); color:var(--ddp-accent, #e8b23a); white-space:nowrap; }',
        '.ddp-watched-row.is-up { box-shadow:inset 2px 0 0 rgba(232,178,58,.45); padding-left:7px; }',
        '.ddp-up { margin-top:3px; }',
        '.ddp-up-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }',
        '.ddp-up-tag { font-size:11.5px; color:var(--ddp-accent, #e8b23a); }',
        '.ddp-up-toggle, .ddp-up-ack { appearance:none; border:1px solid rgba(128,128,128,.35); background:transparent; color:var(--ddp-dim, #9aa0a8); font:inherit; font-size:11px; padding:1px 6px; border-radius:6px; cursor:pointer; }',
        '.ddp-up-toggle:hover, .ddp-up-ack:hover { color:var(--ddp-ink, #e9eaec); border-color:rgba(128,128,128,.6); }',
        '.ddp-up-ack { color:var(--ddp-accent, #e8b23a); border-color:rgba(232,178,58,.4); }',
        '.ddp-up-link { font-size:11px; color:var(--ddp-dim, #9aa0a8); text-decoration:none; border-bottom:1px dotted rgba(128,128,128,.5); }',
        '.ddp-up-note { margin:4px 0 0; padding:6px 8px; max-height:170px; overflow:auto; white-space:pre-wrap; word-break:break-word; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:11px; line-height:1.55; color:var(--ddp-dim, #9aa0a8); background:rgba(128,128,128,.08); border:1px solid rgba(128,128,128,.18); border-radius:6px; }',
        '.ddp-watch-changes .ddp-up-note { max-height:120px; }',
        '.ddp-wtabbar { display:flex; align-items:center; gap:4px; padding:0 0 6px; border-bottom:1px solid rgba(128,128,128,.16); }',
        '.ddp-wtab { appearance:none; border:0; background:transparent; color:var(--ddp-dim, #9aa0a8); font:inherit; font-size:12.5px; padding:4px 9px; border-radius:6px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; }',
        '.ddp-wtab:hover { color:var(--ddp-ink, #e9eaec); background:rgba(128,128,128,.1); }',
        '.ddp-wtab.is-on { color:var(--ddp-ink, #e9eaec); background:rgba(128,128,128,.16); box-shadow:inset 0 -2px 0 var(--ddp-accent, #e8b23a); }',
        '.ddp-wtab-n { font-style:normal; font-size:10.5px; padding:0 5px; border-radius:8px; border:1px solid rgba(128,128,128,.3); color:var(--ddp-dim, #9aa0a8); }',
        '.ddp-wtab-up { font-style:normal; font-size:10.5px; padding:0 5px; border-radius:8px; background:rgba(232,178,58,.16); border:1px solid rgba(232,178,58,.4); color:var(--ddp-accent, #e8b23a); }',
        '.ddp-wtab-hint { margin-left:auto; font-size:11.5px; color:var(--ddp-dim, #9aa0a8); }',
      ].join('\n');
      const el = document.createElement('style');
      el.id = 'ddp-css-watch';
      el.textContent = css;
      document.head.appendChild(el);
    }

    function useWatch() {
      const [state, setState] = useState({
        loading: false,
        items: [],
        watched: [],
        changes: [],
        updates: [],
        unread: 0,
        installed: { items: [], total: 0, outdated: 0, unread: 0 },
        checkedAt: 0,
        error: null,
        loaded: false,
        rateLimited: false,
      });
      const load = useCallback(async (ack) => {
        setState((s0) => Object.assign({}, s0, { loading: true }));
        try {
          const res = await fetch(WATCH_URL + (ack ? '?ack=1' : ''), { headers: { accept: 'application/json' }, cache: 'no-store' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          if (!data || data.ok === false) throw new Error((data && data.error) || '返回异常');
          const changes = data.changes || [];
          const updates = data.updates || [];
          const installed = data.installed && Array.isArray(data.installed.items) ? data.installed : { items: data.items || [], total: (data.items || []).length, outdated: 0, unread: 0 };
          setState({ loading: false, items: data.items || [], watched: data.watched || [], changes, updates, unread: data.unread || updates.length, installed, checkedAt: data.checkedAt || 0, error: null, loaded: true, rateLimited: !!data.rateLimited });
          titleBadge.watch();
          titleBadge.set(ack ? 0 : changes.length + updates.length + (installed.unread || 0));
        } catch (err) {
          setState((s0) => Object.assign({}, s0, { loading: false, error: String((err && err.message) || err), loaded: true }));
        }
      }, []);
      useEffect(() => {
        load(false);
      }, [load]);
      const edit = useCallback(async (action, repo) => {
        try {
          const res = await fetch(WATCH_EDIT_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action, repo }),
          });
          const data = await res.json();
          if (!data || !data.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
          await load(false);
        } catch (err) {
          setState((s0) => Object.assign({}, s0, { error: '关注操作失败：' + String((err && err.message) || err) }));
        }
      }, [load]);
      /** 把某条关注项的当前版本标成已读：只写一条基线，不重新拉一遍。*/
      const ackUpdate = useCallback(async (key, tag) => {
        try {
          const res = await fetch(WATCH_ACK_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key, tag }),
          });
          const data = await res.json();
          if (!data || !data.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
          setState((s0) => {
            const updates = (s0.updates || []).filter((u) => u.key !== key);
            /* 同一个 key 可能既在关注里又在已装里：两边一起记成已读 */
            const old = s0.installed || { items: [], total: 0, outdated: 0, unread: 0 };
            const items = (old.items || []).map((it) => (it.key === key ? Object.assign({}, it, { ackedTag: tag, unread: false }) : it));
            const installed = Object.assign({}, old, { items, unread: items.filter((it) => it.unread).length });
            titleBadge.set((s0.changes || []).length + updates.length + installed.unread);
            return Object.assign({}, s0, { updates, installed, unread: updates.length });
          });
        } catch (err) {
          setState((s0) => Object.assign({}, s0, { error: '已读没记上：' + String((err && err.message) || err) }));
        }
      }, []);
      return {
        loading: state.loading,
        items: state.items,
        watched: state.watched,
        edit,
        changes: state.changes,
        updates: state.updates,
        unread: state.unread,
        installed: state.installed,
        ackUpdate,
        checkedAt: state.checkedAt,
        error: state.error,
        rateLimited: state.rateLimited,
        reload: () => load(false),
        ack: () => load(true),
      };
    }


    /** 一条更新日志：有 release 正文就直接画，没有就点「更新日志」再去拉（懒加载）。*/
    function UpdateNotes(props) {
      const up = props.up || {};
      const [open, setOpen] = useState(false);
      const [log, setLog] = useState(null);
      const toggle = () => {
        const next = !open;
        setOpen(next);
        if (!next || log || up.notes) return;
        setLog({ loading: true });
        const qs = up.repo ? '?repo=' + encodeURIComponent(up.repo) : '?pkg=' + encodeURIComponent(up.npm || '');
        fetch(WATCH_LOG_URL + qs, { headers: { accept: 'application/json' }, cache: 'no-store' })
          .then((res) => res.json())
          .then((j) => {
            const first = j && j.ok && j.notes && j.notes[0] ? j.notes[0].notes : '';
            const text = first || (j && j.text) || '';
            setLog({ loading: false, text, error: j && j.ok === false ? j.error || '' : '' });
          })
          .catch((err) => setLog({ loading: false, error: String((err && err.message) || err) }));
      };
      const body = up.notes || (log && log.text) || '';
      return h(
        'div',
        { className: 'ddp-up' },
        h(
          'div',
          { className: 'ddp-up-head' },
          h('span', { className: 'ddp-up-tag' }, '新版本 ' + (up.tag || '?') + (up.prev ? '（上一个是 ' + up.prev + '）' : '')),
          h('button', { className: 'ddp-up-toggle', onClick: toggle }, open ? '收起日志' : '更新日志'),
          up.url ? h('a', { className: 'ddp-up-link', href: up.url, target: '_blank', rel: 'noreferrer' }, '去看') : null,
        ),
        open
          ? h(
              'pre',
              { className: 'ddp-up-note' },
              log && log.loading
                ? '正在取更新日志…'
                : body ||
                  (log && log.error
                    ? '取不到更新日志（' + log.error + '）'
                    : '这个仓库没有写更新日志。'),
            )
          : null,
      );
    }

    /** 我关注的仓库（插件 / skill / 软件 / 普通项目都能盯）。*/
    function WatchList(props) {
      const w = props.w;
      const [text, setText] = useState('');
      const add = () => {
        const v = String(text || '').trim();
        if (!v) return;
        setText('');
        w.edit('add', v);
      };
      const ago = (iso) => {
        const dd = daysBetween(iso);
        return Number.isFinite(dd) ? (dd < 1 ? '今天' : Math.round(dd) + ' 天前') : '';
      };
      const ups = {};
      for (const u of w.updates || []) ups[u.key] = u;
      return h(
        'div',
        { className: 'ddp-watched' },
        h(
          'div',
          { className: 'ddp-watched-head' },
          h('b', null, '我关注的'),
          w.unread ? h('i', { className: 'ddp-up-count' }, w.unread + ' 个更新') : null,
          h('span', { className: 'ddp-watched-sub' }, '贴 owner/repo、GitHub 链接或 npm 包名；有新版本会标出来'),
        ),
        h(
          'div',
          { className: 'ddp-watched-add' },
          h('input', {
            className: 'ddp-watched-input',
            value: text,
            placeholder: '例如 Ryder191/haloflux，或 npm 包名 dsh-go',
            onChange: (e) => setText(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter') add(); },
          }),
          h('button', { className: 'ddp-tool', onClick: add, disabled: !String(text).trim() }, '关注'),
        ),
        w.watched.length
          ? h(
              'div',
              { className: 'ddp-watched-list' },
              w.watched.map(function (it) {
                const label = it.repo || it.npm || '';
                const up = ups[it.wkey] || null;
                return h(
                  'div',
                  { className: 'ddp-watched-row' + (up ? ' is-up' : ''), key: it.wkey || label },
                  h('span', { className: 'ddp-kind' }, it.kind),
                  h(
                    'div',
                    { className: 'ddp-watched-main' },
                    h(
                      'div',
                      { className: 'ddp-watch-name' },
                      it.htmlUrl ? h('a', { href: it.htmlUrl, target: '_blank', rel: 'noreferrer' }, label) : h('span', null, label),
                      it.tag ? h('em', { className: 'ddp-watch-repo' }, it.tag) : null,
                      up ? h('i', { className: 'ddp-up-badge', title: '关注之后有新版本 ' + up.tag }, '↑ ' + up.tag) : null,
                    ),
                    it.desc ? h('div', { className: 'ddp-watch-desc' }, it.desc) : null,
                    up ? h(UpdateNotes, { up: up }) : null,
                  ),
                  h(
                    'div',
                    { className: 'ddp-watch-side' },
                    up ? h('button', { className: 'ddp-up-ack', title: '标记为已读（看过就不再提醒）', onClick: () => w.ackUpdate(up.key, up.tag) }, '已读') : null,
                    it.stars != null ? h('span', { className: 'ddp-watch-star' }, '★' + fmtStars(it.stars)) : null,
                    it.pushedAt ? h('span', null, ago(it.pushedAt)) : null,
                    it.missing ? h('span', { className: 'ddp-tag ddp-tag-warn' }, '查不到') : null,
                    it.archived ? h('span', { className: 'ddp-tag ddp-tag-warn' }, '已归档') : null,
                    h('button', { className: 'ddp-watched-del', title: '不关注了', onClick: () => w.edit('remove', label) }, '×'),
                  ),
                );
              }),
            )
          : h('div', { className: 'ddp-watched-empty' }, '还没有关注任何仓库或 npm 包。'),
      );
    }

    /** 我安装的：版本落后于 npm 最新版就标出来，更新日志跟关注项同一套（点开才拉）。*/
    function InstalledList(props) {
      const w = props.w;
      const inst = w.installed || { items: [], total: 0, outdated: 0, unread: 0 };
      const rows = inst.items || [];
      const ago = (iso) => {
        const dd = daysBetween(iso);
        return Number.isFinite(dd) ? (dd < 1 ? '今天' : Math.round(dd) + ' 天前') : '';
      };
      const upOf = (it) => ({
        key: it.key,
        tag: it.tag || (it.latest ? 'v' + it.latest : ''),
        prev: it.version,
        repo: it.repo || '',
        npm: it.name,
        notes: it.notes || '',
        url: it.releaseUrl || it.htmlUrl || '',
        title: it.releaseName || '',
      });
      return h(
        'div',
        { className: 'ddp-watched' },
        h(
          'div',
          { className: 'ddp-watched-head' },
          h('b', null, '我安装的'),
          inst.outdated ? h('i', { className: 'ddp-up-count' }, inst.outdated + ' 个有新版本') : null,
          h('span', { className: 'ddp-watched-sub' }, '本机 profile 里的插件 · 比 npm 上的 latest'),
        ),
        rows.length
          ? h(
              'div',
              { className: 'ddp-watched-list' },
              rows.map(function (it) {
                const up = it.hasUpdate ? upOf(it) : null;
                return h(
                  'div',
                  { className: 'ddp-watched-row' + (up ? ' is-up' : ''), key: it.key || it.name },
                  h('span', { className: 'ddp-kind' }, '插件'),
                  h(
                    'div',
                    { className: 'ddp-watched-main' },
                    h(
                      'div',
                      { className: 'ddp-watch-name' },
                      it.htmlUrl ? h('a', { href: it.htmlUrl, target: '_blank', rel: 'noreferrer' }, it.name) : h('span', null, it.name),
                      it.hasUpdate ? h('i', { className: 'ddp-up-badge', title: 'npm 上已经是 ' + it.latest }, '↑ ' + it.latest) : null,
                    ),
                    it.desc ? h('div', { className: 'ddp-watch-desc' }, it.desc) : null,
                    up ? h(UpdateNotes, { up: up }) : null,
                  ),
                  h(
                    'div',
                    { className: 'ddp-watch-side' },
                    up && it.unread ? h('button', { className: 'ddp-up-ack', title: '看过就不再提醒', onClick: () => w.ackUpdate(it.key, up.tag) }, '已读') : null,
                    h('span', { className: 'ddp-watch-ver' }, it.version, it.hasUpdate ? h('i', null, ' → ' + it.latest) : null),
                    it.stars != null ? h('span', { className: 'ddp-watch-star' }, '★' + fmtStars(it.stars)) : null,
                    it.pushedAt ? h('span', null, ago(it.pushedAt)) : null,
                    it.archived ? h('span', { className: 'ddp-tag ddp-tag-warn' }, '已归档') : null,
                    it.missing ? h('span', { className: 'ddp-tag ddp-tag-warn' }, '查不到') : null,
                  ),
                );
              }),
            )
          : h('div', { className: 'ddp-watched-empty' }, '没读到已装插件（看 profile 目录里有没有 dsh-* 包）。'),
      );
    }

    /** 卡片里的两个页签：我关注的 / 我安装的 */
    function WatchTabs(props) {
      const w = props.w;
      const tab = useWatchTab();
      const inst = w.installed || { total: 0, unread: 0 };
      const btn = (id, label, n, ups) =>
        h(
          'button',
          { className: 'ddp-wtab' + (tab === id ? ' is-on' : ''), onClick: () => setWatchTab(id), key: id },
          label,
          n ? h('i', { className: 'ddp-wtab-n' }, String(n)) : null,
          ups ? h('i', { className: 'ddp-wtab-up', title: ups + ' 个更新没看' }, String(ups)) : null,
        );
      return h(
        'div',
        { className: 'ddp-wtabs' },
        h(
          'div',
          { className: 'ddp-wtabbar' },
          btn('watch', '我关注的', (w.watched || []).length, w.unread || 0),
          btn('installed', '我安装的', inst.total || 0, inst.unread || 0),
        ),
        tab === 'installed' ? h(InstalledList, { w: w }) : h(WatchList, { w: w }),
      );
    }

    /* ── 右栏「我关注的」高度：默认按内容长到 66%，顶上的把手可拖，双击还原 ── */
    const WATCH_MIN_H = 112;
    const WATCH_H_KEY = 'ddp.watchH';
    let watchH = (() => {
      try {
        const v = Number(window.localStorage.getItem(WATCH_H_KEY));
        return Number.isFinite(v) && v >= WATCH_MIN_H ? Math.round(v) : 0;
      } catch (e) {
        return 0;
      }
    })();
    const watchHSubs = new Set();
    function setWatchH(px, save) {
      const next = Number(px) > 0 ? Math.round(Number(px)) : 0;
      if (save) {
        try {
          window.localStorage.setItem(WATCH_H_KEY, String(next));
        } catch (e) {
          /* 存不了就算了，这一窗里还是生效的 */
        }
      }
      if (next === watchH) return;
      watchH = next;
      watchHSubs.forEach((f) => f());
    }
    function useWatchH() {
      const [, force] = useState(0);
      useEffect(() => {
        const f = () => force((x) => x + 1);
        watchHSubs.add(f);
        return () => {
          watchHSubs.delete(f);
        };
      }, []);
      return watchH;
    }
    /** 卡片没被拖过高度时的默认高度：按窗口高度取一半，上下封顶，保证它是个确定的像素值 */
    function watchCapPx() {
      const vh = (typeof window !== 'undefined' && Number(window.innerHeight)) || 800;
      return Math.round(Math.min(Math.max(vh * 0.5, 260), 620));
    }
    /** 拖动时的高度：不少于 112，不多于「栏高 − 140」，给上面那块留口气 */
    function clampWatchH(h, colH) {
      const max = Math.max(WATCH_MIN_H, Math.round((Number(colH) || 600) - 140));
      return Math.max(WATCH_MIN_H, Math.min(Math.round(Number(h) || 0), max));
    }
    /** 右栏下面那张卡：把「我关注的」连把手一起包起来，四个视图共用一个高度。*/
    function WatchCard(props) {
      const height = useWatchH();
      const ref = useRef(null);
      const onDown = (e) => {
        const el = ref.current;
        if (!el || typeof window.addEventListener !== 'function') return;
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        const col = el.parentElement;
        const colH = col && col.clientHeight ? col.clientHeight : 600;
        const startY = Number(e && e.clientY) || 0;
        const startH = el.getBoundingClientRect ? el.getBoundingClientRect().height : WATCH_MIN_H;
        const move = (ev) => setWatchH(clampWatchH(startH - ((Number(ev && ev.clientY) || 0) - startY), colH));
        const up = () => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          setWatchH(watchH, true);
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      };
      /* 高度必须落成「一个像素数」：父级高度只要不是确定值，max-height:66% 就等于没写，
         卡片会跟着内容一直长到窗口外，里面的列表也就永远滚不起来。按窗口高度封顶最稳。 */
      const boxH = height || watchCapPx();
      return h(
        'div',
        {
          className: 'dsk-watch' + (height ? ' is-sized' : ''),
          ref: ref,
          style: { height: boxH + 'px', flex: '0 0 auto', maxHeight: height ? '82%' : '100%' },
        },
        h('div', {
          className: 'dsk-grip',
          title: '拖动调整高度，双击还原',
          onMouseDown: onDown,
          onDoubleClick: () => setWatchH(0, true),
        }),
        h(WatchTabs, { w: props.w }),
      );
    }
    function WatchPanel(props) {
      const w = props.w;
      /* 整页的「插件动态」：不给一个像素级的上限，父级高度一旦不是确定值，卡片就会跟着
         内容一直长、被窗口裁掉，滚轮也就无处可滚。这里按实际可用高度封顶，滚动交给卡片自己。 */
      const boxCap = (() => {
        const vh = (typeof window !== 'undefined' && Number(window.innerHeight)) || 800;
        return Math.max(240, Math.round(vh - 140));
      })();
      const ago = (iso) => {
        const dd = daysBetween(iso);
        if (!Number.isFinite(dd)) return '';
        return dd < 1 ? '今天' : Math.round(dd) + ' 天前';
      };
      const stamp = w.checkedAt ? new Date(w.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '—';
      return h(
        'div',
        { className: 'ddp-watch', style: { maxHeight: boxCap + 'px', overflow: 'auto' } },
        h(
          'div',
          { className: 'ddp-watch-head' },
          h(
            'span',
            null,
            w.loading
              ? '正在检查已装插件…'
              : '关注 ' + w.watched.length + ' 个 · 已装 ' + ((w.installed && w.installed.total) || 0) + ' 个 · 检查于 ' + stamp + ' · 有变化才提醒',
            w.rateLimited ? h('i', { className: 'ddp-watch-warn' }, ' · GitHub 限流，仓库活动稍后再查') : null,
          ),
          h('button', { className: 'ddp-tool', onClick: w.reload, disabled: w.loading }, w.loading ? '检查中' : '重新检查'),
        ),
        w.error ? h('div', { className: 'ddp-fail' }, '检查失败：' + w.error) : null,
        h(WatchTabs, { w: w }),
        w.updates.length
          ? h(
              'div',
              { className: 'ddp-watch-changes' },
              w.updates.slice(0, 6).map(function (u, i) {
                return h(
                  'div',
                  { className: 'ddp-watch-change', key: u.key || i },
                  h(
                    'div',
                    { className: 'ddp-wc-head' },
                    h('b', null, u.repo || u.npm),
                    h('span', { className: 'ddp-tag' }, u.kind || '关注'),
                    h('button', { className: 'ddp-up-ack', onClick: () => w.ackUpdate(u.key, u.tag) }, '已读'),
                  ),
                  h(UpdateNotes, { up: u }),
                );
              }),
            )
          : null,
        w.changes.length
          ? h(
              'div',
              { className: 'ddp-watch-changes' },
              w.changes.slice(0, 8).map(function (c, i) {
                const zh = zhLabel(c.name);
                return h(
                  'div',
                  { className: 'ddp-watch-change', key: i },
                  h(
                    'div',
                    { className: 'ddp-wc-head' },
                    zh ? h('span', { className: 'ddp-wc-zh' }, zh) : null,
                    h('b', null, zh ? shortPkg(c.name) : c.name),
                    c.watched ? h('span', { className: 'ddp-tag' }, c.kindLabel || '关注') : null,
                  ),
                  h('div', { className: 'ddp-wc-txt' }, c.text),
                  c.desc ? h('div', { className: 'ddp-wc-sub' }, String(c.desc).slice(0, 90)) : null,
                );
              }),
            )
          : null,
      );
    }

    /* ─────────────────── 数据层：内容版同一套取数 / 润色 / 咨询 ───────────────────
       抽成一个 hook，骨架版直接从它取数据；内容版（DailyPushTab）保持原样不动。 */

    function useDailyData() {
      const [registry, setRegistry] = useState(null);
      const [github, setGithub] = useState(null);
      const [githubRecent, setGithubRecent] = useState(() =>
        ghRecentCache.items && Date.now() - ghRecentCache.at < GH_RECENT_TTL ? ghRecentCache.items : null,
      );
      const [error, setError] = useState(null);
      const [ghExtra, setGhExtra] = useState({ leaders: [], official: [] });
      const [loading, setLoading] = useState(true);
      const [prevStars, setPrevStars] = useState(() => (readSnapshot() || {}).stars || null);

      const [q, setQ] = useState('');
      const [answer, setAnswer] = useState(null);
      const [askModel, setAskModel] = useState('');

      const [introCache, setIntroCache] = useState(() => readIntroCache());
      const introRef = useRef(null);
      if (introRef.current === null) introRef.current = introCache;
      const [tried, setTried] = useState({});
      const [installed, setInstalled] = useState(null);
      const inflight = useRef({});

      /* 搜索框内容（模块级共享，三个版式一起用） */
      const sq = useSearchQuery();
      const sc = useScene();
      /* 分类优先于关键词：点卡片时输入框是空的，用这组词直接筛 */
      const searchT = useMemo(() => {
        const g = sceneById(sc);
        return g ? sceneTerms(g) : searchTerms(sq);
      }, [sq, sc]);

      const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        let doc = null;
        try {
          const reg = await loadRegistry();
          if (!reg || !reg.plugins.length) throw new Error('榜单数据结构异常');
          doc = { plugins: reg.plugins };
          setRegistry({ plugins: reg.plugins, meta: { generatedAt: reg.generatedAt } });
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
        let items = null;
        try {
          const gh = await fetchJson(GITHUB_SEARCH_URL, { headers: { accept: 'application/vnd.github+json' } });
          items = Array.isArray(gh.items) ? gh.items : [];
        } catch (err) {
          items = null;
        }
        setGithub(items);
        let recent = ghRecentCache.items && Date.now() - ghRecentCache.at < GH_RECENT_TTL ? ghRecentCache.items : null;
        if (!recent) {
          /* 先让宿主代取（浏览器直连 GitHub 会被页面策略拦掉）；宿主也被拦时再试直连。*/
          try {
            const viaHost = await fetchJson('/api/daily-consult.recent');
            if (viaHost && Array.isArray(viaHost.items)) recent = viaHost.items;
            if (viaHost && (Array.isArray(viaHost.leaders) || Array.isArray(viaHost.official))) {
              setGhExtra({
                leaders: Array.isArray(viaHost.leaders) ? viaHost.leaders : [],
                official: Array.isArray(viaHost.official) ? viaHost.official : [],
              });
            }
          } catch (err) {
            recent = null;
          }
          if (!recent) {
            try {
              const gh2 = await fetchJson(githubRecentUrl(), {
                headers: { accept: 'application/vnd.github+json' },
              });
              recent = Array.isArray(gh2.items) ? gh2.items : [];
            } catch (err) {
              recent = null;
            }
          }
          if (recent) ghRecentCache = { at: Date.now(), items: recent };
        }
        setGithubRecent(recent);
        if (doc || items) {
          const current = doc ? starsMap(doc.plugins) : {};
          if (items) for (const r of items) current[r.full_name] = r.stargazers_count;
          setPrevStars((readSnapshot() || {}).stars || null);
          writeSnapshot(current);
        }
        setLoading(false);
      }, []);

      const send = useCallback(
        async (textArg) => {
          const question = String(textArg == null ? q : textArg).trim();
          if (!question) return;
          setQ(question);
          setAnswer({ q: question, text: '', meta: '', error: null, running: true, totalMs: 0 });
          const t0 = Date.now();
          let acc = '';

          /* 名字可能没写 owner，也可能压根不在榜单里：先查榜单，再拿 GitHub 搜索兜一次底。
             这样"deepseek-reasonix"这种只写了仓库名的输入也能被钉到具体的 owner/repo 上。 */
          let hits = null;
          const ref = parseRepoRef(question);
          try {
            const local = findCandidates(question, registry);
            const pool = local.exact.length ? local.exact : local.near;
            const word = repoWords(question).filter((w) => !REPO_STOP[w.toLowerCase()])[0];
            if (ref) {
              /* 用户给的是明确仓库：直接查这一条，最准（不在榜单里也能拿到真实数据） */
              try {
                const one = await fetchJson('https://api.github.com/repos/' + ref.owner + '/' + ref.repo, {
                  headers: { accept: 'application/vnd.github+json' },
                });
                if (one && one.full_name) {
                  hits = {
                    remote: {
                      fullName: one.full_name,
                      stars: one.stargazers_count,
                      pushedAt: one.pushed_at,
                      desc: one.description,
                      language: one.language,
                      license:
                        one.license && one.license.spdx_id && one.license.spdx_id !== 'NOASSERTION'
                          ? one.license.spdx_id
                          : '',
                      topics: Array.isArray(one.topics) ? one.topics : [],
                      htmlUrl: one.html_url,
                    },
                    exact: [
                      {
                        fullName: one.full_name,
                        stars: one.stargazers_count,
                        pushedAt: one.pushed_at,
                        desc: one.description,
                      },
                    ],
                    near: [],
                  };
                }
              } catch (err2) {
                hits = { exact: [], near: [], missing: ref.owner + '/' + ref.repo };
              }
            }
            if (!hits && !pool.length && word && word.length >= 3 && /^[a-z0-9_.-]+$/i.test(word)) {
              const gh = await fetchJson(
                'https://api.github.com/search/repositories?q=' + encodeURIComponent(word) + '&per_page=5',
                { headers: { accept: 'application/vnd.github+json' } },
              );
              const items = gh && Array.isArray(gh.items) ? gh.items : [];
              if (items.length) {
                const mapped = items.map((it) => ({
                  fullName: it.full_name,
                  stars: it.stargazers_count,
                  pushedAt: it.pushed_at,
                  desc: it.description,
                }));
                const same = mapped.filter(
                  (p) => String(p.fullName || '').toLowerCase().split('/')[1] === String(word).toLowerCase(),
                );
                hits = { exact: same.length ? same : mapped.slice(0, 3), near: [] };
              }
            }
          } catch (err) {
            /* 搜索失败就当没有候选，让模型照实说没查到 */
          }

          const payload = buildConsultQuestion(question, { installed, registry, introOf }, hits);
          {
            const fromHits = hits && hits.exact && hits.exact.length === 1 ? hits.exact[0].fullName : '';
            const fromReg = ref
              ? (registry && registry.plugins || []).find(
                  (p) => String(p.fullName || '').toLowerCase() === (ref.owner + '/' + ref.repo).toLowerCase(),
                )
              : null;
            const locked = fromReg
              ? fromReg.fullName
              : hits && hits.remote
                ? hits.remote.fullName
                : fromHits;
            if (locked) setAnswer((s2) => (s2 ? Object.assign({}, s2, { resolved: locked }) : s2));
          }
          try {
            const res = await fetch(CONSULT_ASK_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
              body: JSON.stringify({ question: payload }),
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            if (!res.body) throw new Error('浏览器没有 response.body，无法流式读取');
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            for (;;) {
              const step = await reader.read();
              if (step.done) break;
              buf += decoder.decode(step.value, { stream: true });
              let nl = buf.indexOf('\n');
              while (nl >= 0) {
                const line = buf.slice(0, nl);
                buf = buf.slice(nl + 1);
                nl = buf.indexOf('\n');
                if (!line.trim()) continue;
                let msg = null;
                try {
                  msg = JSON.parse(line);
                } catch (err) {
                  continue;
                }
                if (msg.t === 'delta') {
                  acc += msg.text;
                  setAnswer((s) => (s ? Object.assign({}, s, { text: acc }) : s));
                } else if (msg.t === 'meta') {
                  setAnswer((s) => (s ? Object.assign({}, s, { meta: msg.provider + ' / ' + msg.model }) : s));
                } else if (msg.t === 'error') {
                  setAnswer((s) => (s ? Object.assign({}, s, { error: msg.message }) : s));
                }
              }
            }
            setAnswer((s) => (s ? Object.assign({}, s, { running: false, totalMs: Date.now() - t0 }) : s));
          } catch (err) {
            setAnswer((s) =>
              s ? Object.assign({}, s, { running: false, error: (err && err.message) || String(err) }) : s,
            );
          }
        },
        [q, installed, registry, introCache],
      );

      useEffect(() => {
        load();
      }, [load]);

      useEffect(() => {
        let alive = true;
        fetch(CONSULT_HEALTH_URL, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!alive || !j || !j.defaultSelection) return;
            const d = j.defaultSelection;
            setAskModel(d.provider + ' / ' + d.model);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, []);

      useEffect(() => {
        let alive = true;
        fetch(INSTALLED_URL, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => {
            if (!alive || !j || !j.ok || !Array.isArray(j.names)) return;
            setInstalled(j.names);
          })
          .catch(() => {});
        return () => {
          alive = false;
        };
      }, []);

      const ghFresh = useMemo(
        () =>
          (github || [])
            .filter((r) => daysBetween(r.created_at) <= NEW_WINDOW_DAYS)
            .slice(0, 5)
            .map((r) => ({
              fullName: r.full_name,
              url: r.html_url,
              description: r.description || '',
              stars: r.stargazers_count,
              pushedAt: r.pushed_at,
              createdAt: r.created_at,
            })),
        [github],
      );

      const ghToday = useMemo(
        () =>
          (githubRecent || [])
            .filter((r) => !r.archived && !r.fork)
            .map((r) => {
              const row = {
                fullName: r.full_name,
                url: r.html_url,
                description: r.description || '',
                stars: r.stargazers_count,
                pushedAt: r.pushed_at,
                createdAt: r.created_at,
                topics: (r.topics || []).filter((t) => !/^(dsh-plugin|dsh|plugin|plugins|deepseek|deepseek-harness|harness|ai|agent|llm)$/i.test(String(t))),
                language: r.language || '',
                live: true,
              };
              const sc = scoreRepo(row);
              row.score = sc.score;
              row.badges = sc.badges;
              return row;
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, 8),
        [githubRecent],
      );

      const view = useMemo(() => {

        const plugins = registry ? registry.plugins : [];
        const tr = todayRef(plugins);
        const live = ghToday.slice(0, SK_PER_COL);
        const today = live.length ? live : pickToday(plugins, tr.ref).slice(0, SK_PER_COL);
        const fresh = pickNew(plugins).slice(0, SK_PER_COL);
        const rising = pickRising([...plugins, ...ghFresh], prevStars);
        const lead = today[0] || pickNew(plugins)[0] || null;
        /* ── 三榜并列用的数据（版式 C）── */
        const pack = (r) => denseRow(r);
        const regRows = regRowsOf(registry);
        const liveRows = (githubRecent || []).map(pack).filter(Boolean).filter((r) => !isOfficialRepo(r.fullName));
        const leadersAll = (ghExtra.leaders || [])
          .map(pack)
          .filter(Boolean)
          .filter((r) => !isOfficialRepo(r.fullName));
        /* 官方：优先用宿主给的；宿主没给（限流/旧进程）就从三处数据里按组织名捞回来 */
        const officialRows = uniqByFullName(
          (ghExtra.official || [])
            .map(pack)
            .filter(Boolean)
            .concat((ghExtra.leaders || []).map(pack).filter(Boolean).filter((r) => isOfficialRepo(r.fullName)))
            .concat(regRows.filter((r) => isOfficialRepo(r.fullName))),
        )
          .sort((a, b) => (b.stars || 0) - (a.stars || 0))
          .slice(0, 4);
        const byTime = (key) =>
          liveRows
            .slice()
            .sort((a, b) => (new Date(b[key] || 0).getTime() || 0) - (new Date(a[key] || 0).getTime() || 0))
            .slice(0, 15);
        const starLeaders = leadersAll
          .filter(looksLikeDshPlugin)
          .sort((a, b) => (b.stars || 0) - (a.stars || 0))
          .slice(0, 15);
        const regPlugins = regRows.filter((r) => !isOfficialRepo(r.fullName) && looksLikeDshPlugin(r));
        const starsTop = starLeaders.length
          ? starLeaders
          : regPlugins.slice().sort((a, b) => (b.stars || 0) - (a.stars || 0)).slice(0, 15);
        const newTop = liveRows.length
          ? byTime('createdAt')
          : pickNew(plugins).map(pack).filter(Boolean).filter((r) => !isOfficialRepo(r.fullName)).slice(0, 15);
        const actTop = liveRows.length
          ? byTime('pushedAt')
          : pickToday(plugins, tr.ref).map(pack).filter(Boolean).filter((r) => !isOfficialRepo(r.fullName)).slice(0, 15);
        const others = uniqByFullName(
          leadersAll.concat(regRows.filter((r) => !isOfficialRepo(r.fullName) && !looksLikeDshPlugin(r))),
        )
          .filter((r) => !looksLikeDshPlugin(r))
          .sort((a, b) => (b.stars || 0) - (a.stars || 0))
          .slice(0, 9);
        const out = {
          today,
          fresh,
          rising,
          lead,
          all: plugins,
          total: plugins.length,
          newest: tr.newest,
          staleDays: tr.stale,
          liveCount: live.length,
          liveReady: githubRecent !== null,
        starsTop,
        newTop,
        actTop,
        others,
        official: officialRows,
        };
        /* 有关键词时：所有榜都按相关度重排，只留命中的 */
        if (searchT.length) {
          out.starsTop = applySearch(out.starsTop, searchT, 30);
          out.newTop = applySearch(out.newTop, searchT, 30);
          out.actTop = applySearch(out.actTop, searchT, 30);
          out.others = applySearch(out.others, searchT, 9);
          out.official = applySearch(out.official, searchT, 4);
          out.today = applySearch(out.today, searchT);
          out.fresh = applySearch(out.fresh, searchT);
          out.rising = applySearch(out.rising, searchT);
          out.lead = out.today[0] || out.starsTop[0] || null;
          out.searchHit = out.starsTop.length + out.newTop.length + out.actTop.length;
        }
        out.searching = searchT.length > 0;
        out.searchTerms = searchT;
        out.scene = sc;
        return out;
      }, [registry, prevStars, ghFresh, ghToday, ghExtra, searchT, sc]);

      const isInstalled = (p) => {
        if (!installed) return null;
        const name = String(p.fullName || '');
        const short = name.split('/')[1] || name;
        for (const n of installed) {
          if (!n) continue;
          if (n === name || n === short || n.endsWith('/' + short)) return true;
        }
        return false;
      };

      const introOf = (p) => {
        const hit = cachedIntro(introCache, p);
        if (hit) return hit;
        const zh = zhIntro(p);
        return { one: zh.intro, a: '', b: '', rule: true };
      };

      useEffect(() => {
        if (!view.lead) return;
        const wanted = [];
        const push = (p) => {
          if (p && p.fullName && !wanted.some((w) => w.fullName === p.fullName)) wanted.push(p);
        };
        push(view.lead);
        view.today.forEach(push);
        view.fresh.forEach(push);
        view.rising.forEach((r) => push(r.plugin));
        const missing = wanted.filter(
          (p) => !cachedIntro(introCache, p) && !tried[p.fullName] && !inflight.current[p.fullName],
        );
        if (!missing.length) return;

        const batches = [];
        for (let i = 0; i < missing.length; i += INTRO_BATCH) batches.push(missing.slice(i, i + INTRO_BATCH));

        batches.forEach((batch) => {
          for (const p of batch) inflight.current[p.fullName] = true;
          fetch(INTRO_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              items: batch.map((p) => ({
                name: p.fullName,
                desc: cleanText(p.description || '').slice(0, 420),
                topics: (p.topics || []).slice(0, 6),
                stars: p.stars || 0,
                lang: p.language || '',
              })),
            }),
          })
            .then((res) => {
              if (!res.ok) throw new Error('intros ' + res.status);
              return readIntroStream(res, (item) => {
                const src = batch.find((p) => p.fullName === item.name);
                const next = Object.assign({}, introRef.current);
                next[item.name] = {
                  one: item.one,
                  a: item.a || '',
                  b: item.b || '',
                  up: src ? src.pushedAt : '',
                  at: Date.now(),
                };
                introRef.current = next;
(next);
                setIntroCache(next);
              });
            })
            .catch(() => {})
            .finally(() => {
              const marks = {};
              for (const p of batch) {
                delete inflight.current[p.fullName];
                marks[p.fullName] = true;
              }
              setTried((prev) => Object.assign({}, prev, marks));
            });
        });
      }, [view, introCache, tried]);

      return {
        registry,
        loading,
        error,
        view,
        ghFresh,
        prevStars,
        installed,
        isInstalled,
        introOf,
        reload: load,
        askModel,
        consult: {
          q,
          setQ,
          answer,
          send,
          clear: () => setAnswer(null),
        },
      };
    }

    /* ───────────────────────────── 界面零件（真内容） ───────────────────────────── */

    function frameOpen(p) {
      try {
        const url = repoUrl(p);
        if (url) window.open(url, '_blank', 'noreferrer');
      } catch (err) {
        /* 打不开就算了 */
      }
    }

    /** 从「owner/repo」里取 repo 部分，太长就中间省略。 */
    function shortName(name) {
      const s = String(name || '');
      const cut = s.split('/')[1] || s;
      return cut.length > 22 ? cut.slice(0, 21) + '…' : cut;
    }

    /** 标签：沿用中文介绍生成器里识别出的能力标签。 */
    function frameTags(p) {
      try {
        const zh = zhIntro(p);
        return [zh.label].concat(zh.extraLabels || []).filter(Boolean).slice(0, 3);
      } catch (err) {
        return [];
      }
    }

    /** 顶部快讯横带：涨得最快 + GitHub 实时，一共 9 位。 */
    function WireBand(props) {
      const d = props.d;
      const cells = [];
      d.view.rising.slice(0, 5).forEach((r) => {
        cells.push({ key: 'up-' + r.plugin.fullName, delta: '+' + r.delta, p: r.plugin });
      });
      d.ghFresh.slice(0, 4).forEach((p) => {
        cells.push({ key: 'gh-' + p.fullName, delta: '新', p: p });
      });
      const used = {};
      cells.forEach((c) => {
        used[c.p.fullName] = true;
      });
      for (const p of d.view.today.concat(d.view.fresh)) {
        if (cells.length >= 9) break;
        if (used[p.fullName]) continue;
        used[p.fullName] = true;
        cells.push({ key: 'sel-' + p.fullName, delta: '·', p: p });
      }

      const hint =
        '涨得最快 ' + d.view.rising.length + ' · GitHub 实时 ' + (d.ghFresh ? d.ghFresh.length : 0);

      return h(
        'div',
        { className: 'ddp-wire' },
        h('div', { className: 'ddp-col-h' }, h('h3', null, '快讯'), h('span', null, hint)),
        h(
          'div',
          { className: 'ddp-wire-b' },
          cells.map((c, i) =>
            h(
              'div',
              { key: c.key, className: 'fr-chipslot' },
              h(
                'div',
                {
                  className: 'fr-chip',
                  title: c.p.fullName + ' · ' + cleanText(c.p.description || '').slice(0, 120),
                  onClick: () => props.onAsk(c.p),
                },
                h('em', null, String(i + 1).padStart(2, '0')),
                h('b', null, c.delta),
                h('span', null, shortName(c.p.fullName)),
              ),
            ),
          ),
          cells.length ? null : h('div', { className: 'fr-emptynote' }, '还没有涨幅数据：明天再打开就有了。'),
        ),
      );
    }

    /** 头条：名字 / 一句话 / 两条要点 / 事实 / 安装命令 / 操作。 */
    function LeadBlock(props) {
      const p = props.p;
      if (!p) return h('div', { className: 'fr-emptynote' }, props.empty || '这一窗里没有仓库有动静。');
      const zh = props.zh || { one: '', a: '', b: '', rule: true };
      const facts = [];
      if (p.stars) facts.push(['星标', fmtStars(p.stars)]);
      if (p.language) facts.push(['语言', p.language]);
      if (p.license) facts.push(['许可', p.license]);
      const days = Math.round(daysBetween(p.pushedAt) || 0);
      facts.push(['更新', days <= 0 ? '今天' : days + ' 天前']);
      const points = [zh.a, zh.b].filter(Boolean);
      const tags = frameTags(p);
      const inst = props.installed;

      return h(
        'div',
        { className: 'fr-lead' },
        h(
          'div',
          { className: 'fr-kicker' },
          '今日精选 · 头条' + (zh.rule ? '' : ' · AI 摘要') + (tags.length ? ' · ' + tags.join(' / ') : ''),
        ),
        h('h2', { className: 'fr-title', title: p.fullName }, p.fullName),
        h('p', { className: 'fr-lede' }, zh.one || cleanText(p.description || '') || '（暂无描述）'),
        points.length
          ? h(
              'ul',
              { className: 'fr-points' },
              points.map((t, i) => h('li', { key: i }, t)),
            )
          : null,
        h(
          'div',
          { className: 'fr-facts' },
          facts.map((f, i) => h('span', { key: i }, h('b', null, f[0] + ' '), f[1])),
        ),
        h('div', { className: 'fr-cmd' }, installCmd(p)),
        h(
          'div',
          { className: 'fr-acts' },
          h(
            'button',
            {
              className: 'fr-btn on',
              onClick: () => {
                copyText(installCmd(p));
              },
            },
            '复制安装命令',
          ),
          h('button', { className: 'fr-btn', onClick: () => frameOpen(p) }, '打开仓库'),
          h('button', { className: 'fr-btn', onClick: () => props.onAsk(p) }, '问一下'),
          inst === true ? h('span', { className: 'fr-btn on' }, '已装') : null,
        ),
      );
    }

    /** 清单一块：5 行，点名字开仓库、点「问」带到咨询区。 */
    function ListBlock(props) {
      const rows = props.rows || [];
      return h(
        'div',
        { className: 'fr-list' },
        rows.length
          ? rows.map((p, i) =>
              h(
                'div',
                { key: p.fullName, className: 'fr-row' },
                h('span', { className: 'fr-idx' }, i + 1),
                h(
                  'div',
                  { className: 'fr-slot-main' },
                  h(
                    'div',
                    { className: 'fr-name', title: p.fullName, onClick: () => frameOpen(p) },
                    p.fullName,
                  ),
                  h('div', { className: 'fr-one' }, (props.introOf(p) || {}).one || ''),
                  h(
                    'div',
                    { className: 'fr-tags' },
                    (p.badges || []).map((t, k) => h('span', { key: 'b' + k, className: 'fr-tag fr-tag-hl' }, t)),
                    frameTags(p).map((t, k) => h('span', { key: k, className: 'fr-tag' }, t)),
                    props.installedOf(p) === true ? h('span', { className: 'fr-tag' }, '已装') : null,
                  ),
                ),
                h(
                  'div',
                  { className: 'fr-side' },
                  h(
                    'div',
                    { className: 'fr-stars' },
                    props.deltaOf ? '+' + props.deltaOf(p) : '★ ' + fmtStars(p.stars),
                  ),
                  h('div', { className: 'fr-upd' }, agoShort(p.pushedAt)),
                  h('button', { className: 'fr-mini', onClick: () => props.onAsk(p) }, '问'),
                ),
              ),
            )
          : h('div', { className: 'fr-emptynote' }, props.empty || '暂无'),
        h(
          'div',
          { className: 'fr-more' },
          rows.length
            ? '共 ' + rows.length + ' 条 · 点名字开仓库 · 点「问」带到右边咨询'
            : '',
        ),
      );
    }

    /** 咨询：单独一块，输入 + 快捷问题 + 流式回答全在这一块里闭合。 */
    function AskPanel(props) {
      const c = props.d.consult;
      const quick = ['值得装吗', '能干什么', '有什么坑', '和我装的重复吗'];
      const ans = c.answer;
      const canSend = !!(c.q || '').trim() && !(ans && ans.running);

      return h(
        'section',
        { className: 'ddp-col fr-askcol' },
        h(
          'div',
          { className: 'ddp-col-h' },
          h('h3', null, '咨询'),
          h('span', null, props.d.askModel ? props.d.askModel : '看到疑似有用的，就在这里问'),
        ),
        h(
          'div',
          { className: 'ddp-col-b fr-ask-b' },
          h(
            'div',
            { className: 'fr-ask-row' },
            h('textarea', {
              className: 'ddp-ask-in fr-ask-in fr-ask-ta',
              placeholder:
                '贴插件名 / 仓库链接 / 一句话描述，也可以直接贴整段 README 或 package.json（Cmd/Ctrl+Enter 发送）',
              rows: 3,
              value: c.q,
              onChange: (e) => c.setQ(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  c.send();
                }
              },
              disabled: !!(ans && ans.running),
            }),
            h(
              'button',
              {
                className: 'ddp-btn ddp-btn-solid fr-ask-go',
                onClick: () => c.send(),
                disabled: !canSend,
              },
              ans && ans.running ? '…' : '问',
            ),
          ),
          h(
            'div',
            { className: 'fr-ask-qs' },
            quick.map((t, i) =>
              h(
                'button',
                {
                  key: i,
                  className: 'fr-ask-q',
                  disabled: !!(ans && ans.running),
                  onClick: () => c.send((c.q ? c.q + '｜' : '') + t),
                },
                t,
              ),
            ),
          ),
          h(
            'div',
            { className: 'fr-slot grow' },
            h(
              'div',
              { className: 'fr-slot-k' },
              ans ? (ans.running ? '回答中…' : '回答') : '回答区 · 流式显示在这里（块内闭合）',
            ),
            h(
              'div',
              { className: 'fr-ans' + (ans && ans.error ? ' err' : '') },
              ans
                ? ans.error
                  ? '出错：' + ans.error
                  : ans.text
                    ? linkifyText(ans.text)
                    : ans.running
                      ? '…'
                      : '（空）'
                : '在上面的框里贴一个插件名、仓库链接或一句话描述，回车或点「问」。',
            ),
            ans && !ans.error && !ans.running
              ? (function () {
                  const list = collectRefs(ans.text, ans.resolved);
                  if (!list.length) return null;
                  return h(
                    'div',
                    { className: 'fr-refs' },
                    h('span', { className: 'fr-refs-k' }, '参考'),
                    list.map((name) => h(RefChip, { key: name, name: name })),
                  );
                })()
              : null,
            ans && (ans.meta || ans.resolved)
              ? h(
                  'div',
                  { className: 'fr-ans-meta' },
                  (ans.resolved ? '已锁定 ' + ans.resolved + ' · ' : '') +
                    (ans.meta || '') +
                    (ans.totalMs ? ' · ' + (ans.totalMs / 1000).toFixed(1) + 's' : ''),
                )
              : null,
          ),
        ),
      );
    }

    function FrameCol(props) {
      return h(
        'section',
        { className: 'ddp-col' },
        h('div', { className: 'ddp-col-h' }, h('h3', null, props.title), h('span', null, props.hint)),
        h('div', { className: 'ddp-col-b' }, props.children),
      );
    }

    /* ── 版式 B：顶部快讯横带 → 上排 头条 | 咨询 → 下排 今日精选 | 新出现 ── */
    function FrameB(props) {
      const d = props.d;
      const askAbout = (p) => {
        const desc = cleanText(p.description || '').slice(0, 200);
        d.consult.setQ('这个插件值不值得装：' + p.fullName + (desc ? '\n' + desc : ''));
      };

      return h(
        'div',
        { className: 'ddp-body' },
        h(WireBand, { d: d, onAsk: askAbout }),
        h(
          'div',
          { className: 'ddp-row ddp-row-top' },
          h(
            FrameCol,
            { title: '头条', hint: d.view.lead ? '今日精选 · 1' : '空' },
            h(LeadBlock, {
              p: d.view.lead,
              zh: d.view.lead ? d.introOf(d.view.lead) : null,
              installed: d.view.lead ? d.isInstalled(d.view.lead) : null,
              onAsk: askAbout,
              empty: d.loading ? '正在取榜单…' : '这一窗里没有仓库有动静。',
            }),
          ),
          h(AskPanel, { d: d }),
        ),
        h(
          'div',
          { className: 'ddp-row ddp-row-bot' },
          h(
            FrameCol,
            {
              title: d.view.liveCount
                ? '综合榜'
                : d.view.liveReady && d.view.staleDays > 2
                  ? '最新一批'
                  : '今日精选',
              hint:
                d.view.today.length +
                ' 条 · ' +
                (d.view.liveCount
                  ? '实时 · 新建/活跃/热度加权（45/30/25）'
                  : d.view.liveReady && d.view.staleDays > 2
                    ? '数据停在 ' + mdText(d.view.newest)
                    : '近 24 小时有提交'),
            },
            h(ListBlock, {
              rows: d.view.today,
              introOf: d.introOf,
              installedOf: d.isInstalled,
              onAsk: askAbout,
              empty: d.loading
                ? '正在取榜单…'
                : d.view.staleDays > 2
                  ? '近 7 天没有插件更新，榜单数据也停在 ' + mdText(d.view.newest) + '。'
                  : '这一窗里没有刚提交过的仓库。',
            }),
          ),
          h(
            FrameCol,
            { title: '新出现', hint: d.view.fresh.length + ' 条 · 近 ' + NEW_WINDOW_DAYS + ' 天收录' },
            h(ListBlock, {
              rows: d.view.fresh,
              introOf: d.introOf,
              installedOf: d.isInstalled,
              onAsk: askAbout,
              empty: d.loading ? '正在取榜单…' : '这一窗里没有新仓库记录。',
            }),
          ),
        ),
      );
    }

    function FramePanel() {
      const d = useDailyData();
      const w = useWatch();
      const [tab, setTab] = useState('today');
      useEffect(() => {
        ensureDdpCss();
        ensureWatchCss();
      }, []);

      const stale = d.registry ? Math.round(daysBetween(d.registry.meta && d.registry.meta.generatedAt) || 0) : null;
      const now = new Date();
      const dateText =
        now.getFullYear() +
        ' 年 ' +
        (now.getMonth() + 1) +
        ' 月 ' +
        now.getDate() +
        ' 日 · 星期' +
        '日一二三四五六'[now.getDay()];

      const stats = [
        '今日精选 ' + d.view.today.length,
        '新出现 ' + d.view.fresh.length,
        '涨得最快 ' + d.view.rising.length,
        'GitHub 实时 ' + (d.ghFresh ? d.ghFresh.length : '—'),
        stale != null && stale > 2
          ? '⚠ 榜单已停更 ' + stale + ' 天'
          : '更新 ' + (stale == null ? '—' : stale <= 0 ? '今天' : stale + ' 天前'),
      ];

      return h(
        'div',
        { className: 'ddp-frame' },

        h(
          'div',
          { className: 'ddp-mast' },
          h(
            'div',
            null,
            h('h1', null, '每日推送'),
            h(
              'div',
              { className: 'ddp-mast-sub' },
              '收录 ' + (d.view.total || '—') + ' 个仓库 · 榜单 ' +
                ((d.registry && d.registry.meta && d.registry.meta.generatedAt) || '—').slice(0, 10),
            ),
          ),
          h(
            'div',
            { className: 'ddp-mast-tools' },
            h('span', { className: 'ddp-frame-note' }, dateText),
            h(
              'button',
              { className: 'ddp-tool', onClick: d.reload, disabled: d.loading },
              d.loading ? '刷新中' : '刷新',
            ),
          ),
        ),

        h(
          'div',
          { className: 'ddp-stats' },
          stats.map((t, i) => h('span', { key: i, className: 'ddp-stat' }, t)),
        ),

        d.error
          ? h('div', { className: 'ddp-fail' }, '榜单数据加载失败：' + d.error)
          : null,

        h(
          'div',
          { className: 'ddp-tabs' },
          h(
            'button',
            { className: 'ddp-tab' + (tab === 'today' ? ' is-on' : ''), onClick: () => setTab('today') },
            '今日精选',
          ),
          h(
            'button',
            {
              className: 'ddp-tab' + (tab === 'watch' ? ' is-on' : ''),
              onClick: () => {
                setTab('watch');
                w.ack();
              },
            },
            '插件动态',
            w.changes.length ? h('b', { className: 'ddp-tab-n' }, String(w.changes.length)) : null,
          ),
        ),

        tab === 'watch' ? h(WatchPanel, { w: w }) : h(FrameB, { d: d }),

        h(
          'footer',
          { className: 'ddp-foot' },
          h('span', null, '数据 dsh-recommend + GitHub · 中文介绍由本地模型生成并缓存（最多 200 条）'),
          h('span', null, '收录不等于安全背书，装之前先看一眼源码'),
        ),
      );
    }

    /* ─────────── 版式 C（密度优先）：官方置顶条 / 三榜并列 / 其他项目 / 咨询 ─────────── */

    /* 出问题时的回退开关：控制台执行 window.__DDP_DENSE = false 再刷新，就回到旧版式 */
    const DENSE_MODE = (function () {
      try {
        if (typeof window !== 'undefined' && window.__DDP_DENSE === false) return false;
      } catch (err) {
        /* 忽略 */
      }
      return true;
    })();

    const DENSE_KEY = 'dsh-daily-push:dense:v1';
    const DENSE_DEFAULT = {
      blur: true, scale: 1, alpha: 0.55, theme: 'auto' };
    const DENSE_SCALES = [0.94, 1, 1.1];
    const DENSE_ALPHAS = [0.42, 0.55, 0.78];
    const DENSE_BLUR = [true, false];

    function readDensePrefs() {
      try {
        const raw = window.localStorage.getItem(DENSE_KEY);
        if (!raw) return Object.assign({}, DENSE_DEFAULT);
        const j = JSON.parse(raw) || {};
        return {
          scale: DENSE_SCALES.indexOf(j.scale) >= 0 ? j.scale : DENSE_DEFAULT.scale,
          alpha: DENSE_ALPHAS.indexOf(j.alpha) >= 0 ? j.alpha : DENSE_DEFAULT.alpha,
          theme: j.theme === 'dark' || j.theme === 'light' ? j.theme : 'auto',
          blur: j.blur === false ? false : true,
        };
      } catch (err) {
        return Object.assign({}, DENSE_DEFAULT);
      }
    }

    function writeDensePrefs(prefs) {
      try {
        window.localStorage.setItem(DENSE_KEY, JSON.stringify(prefs));
      } catch (err) {
        /* 忽略 */
      }
    }

    function isOfficialRepo(name) {
      return /^deepseek-ai\//i.test(String(name || ''));
    }

    /* 官方的东西只出现在底部「官方仓库」卡里，不进任何榜、任何列、搜索结果和推荐。
       只认 owner=deepseek-ai 不够：npm 那条官方包可能只剩包名（@deepseek-ai/dsh-…），
       仓库地址也可能只留在 repoUrl 里。 */
    function isOfficialRow(row) {
      if (!row) return false;
      const fn = String(row.fullName || '');
      const nm = String(row.name || row.displayName || '');
      const repo = String(row.repoUrl || row.url || '');
      return isOfficialRepo(fn) || /^@deepseek-ai\//i.test(nm) || /github\.com\/deepseek-ai\//i.test(repo);
    }

    /** npm 行只有包名时也要能点：落到 npm 包页，而不是拼一个不存在的 github 地址。 */
    function npmPageOf(row) {
      const url = String((row && row.npmUrl) || '');
      if (/^https?:\/\/(www\.)?npmjs\.com\/package\//i.test(url)) return url;
      const name = String((row && (row.name || row.displayName)) || '').trim();
      return name ? 'https://www.npmjs.com/package/' + name : '';
    }

    /** 仓库地址常带 git+ 前缀和 .git 尾巴，直接塞进 href 浏览器不认——统一还原成网页地址。 */
    function ghPageOf(row) {
      const raw = String((row && (row.repoUrl || row.url)) || '')
        .trim()
        .replace(/^git\+/i, '');
      const m = /^https?:\/\/(?:www\.)?github\.com\/([^/#?]+)\/([^/#?]+?)(?:\.git)?(?:[\/#?].*)?$/i.exec(raw);
      if (m) return 'https://github.com/' + m[1] + '/' + m[2];
      if (/^https?:\/\//i.test(raw) && !/npmjs\.com/i.test(raw) && !/github\.com/i.test(raw)) return raw;
      const fn = String((row && row.fullName) || '');
      return /^[^/\s]+\/[^/\s]+$/.test(fn) ? 'https://github.com/' + fn : '';
    }

    function looksLikeDshPlugin(row) {
      const name = String((row && row.fullName) || '');
      const desc = String((row && row.description) || '');
      /* 只看名字和描述：这些仓库几乎都挂着 dsh-plugin 标签，用标签判断等于全算插件 */
      return /(^|[/-])dsh/i.test(name) || /deepseek[\s-]?harness/i.test(desc);
    }

    /** 有中文就用中文；英文的交给宿主批量翻译（一次请求，宿主带磁盘缓存）。 */
    const HAS_CJK = /[\u4e00-\u9fa5]/;

    /** 一条一块地问宿主，返回 {name: zh}；失败/漏翻不抛错，交给下一轮补。 */
    function zhAsk(items) {
      return fetch(ZH_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items }),
      })
        .then((res) => res.json())
        .then((j) => (j && j.map) || {})
        .catch(() => ({}));
    }

    /* 榜单、全量三列、搜索、猜你喜欢都会画行，翻译就跟着「画出来的行」走：
       行一出现就排进队列，攒够 15 条问一次宿主（宿主自带磁盘缓存），
       翻到第几页就翻第几页——不用预先猜哪批会露出来，也不会为了 3000 行一次问光。 */
    const ZH_STORE = new Map();
    const ZH_INFLIGHT = new Set();
    const ZH_FAILED = new Map();
    const ZH_SUBS = new Set();
    let zhQueue = [];
    let zhTimer = null;

    function zhEmit() {
      for (const f of ZH_SUBS) {
        try {
          f();
        } catch (e) {
          /* 单个订阅出错别拖垮别的 */
        }
      }
    }

    /** 一次最多 15 条；没翻到的记一次失败，两次之后不再追（避免一直重问同一个词）。 */
    function zhFlush() {
      zhTimer = null;
      const batch = zhQueue.splice(0, 15);
      if (!batch.length) return;
      zhAsk(batch).then((got) => {
        const map = got || {};
        let ok = 0;
        for (const it of batch) {
          ZH_INFLIGHT.delete(it.name);
          const v = map[it.name];
          if (v && !ZH_STORE.has(it.name)) {
            ZH_STORE.set(it.name, v);
            ok += 1;
          } else if (!v) {
            ZH_FAILED.set(it.name, (ZH_FAILED.get(it.name) || 0) + 1);
          }
        }
        if (ok) zhEmit();
        if (zhQueue.length) zhTimer = setTimeout(zhFlush, ok ? 0 : 1200);
      });
    }

    function requestZh(name, desc) {
      const n = String(name || '');
      const d = String(desc || '').trim();
      if (!n || !d || HAS_CJK.test(d)) return;
      if (ZH_STORE.has(n) || ZH_INFLIGHT.has(n)) return;
      if ((ZH_FAILED.get(n) || 0) >= 2) return;
      ZH_INFLIGHT.add(n);
      zhQueue.push({ name: n, desc: d.slice(0, 400) });
      if (!zhTimer) zhTimer = setTimeout(zhFlush, zhQueue.length >= 15 ? 30 : 220);
    }

    /** 订阅翻译表：谁画了行谁订阅，翻译到一条就重画一次。 */
    function useZhLive() {
      const [, bump] = useState(0);
      useEffect(() => {
        let alive = true;
        const f = () => {
          if (alive) bump((x) => x + 1);
        };
        ZH_SUBS.add(f);
        return () => {
          alive = false;
          ZH_SUBS.delete(f);
        };
      }, []);
      return ZH_STORE;
    }

    const ZH_MEM = { at: 0, map: {} };
    function useZh(list) {
      const [map, setMap] = useState(() => (Date.now() - ZH_MEM.at < 300000 ? ZH_MEM.map : {}));
      const key = useMemo(() => (list || []).map((x) => x.name).join('|'), [list]);
      useEffect(() => {
        const todo = (list || []).filter((x) => x && x.name && x.desc && !HAS_CJK.test(x.desc));
        if (!todo.length) return undefined;
        let alive = true;
        const absorb = (got) => {
          if (!alive || !got) return;
          const keys = Object.keys(got);
          if (!keys.length) return;
          setMap((prev) => {
            const next = Object.assign({}, prev);
            let changed = false;
            for (const k of keys) {
              if (got[k] && next[k] !== got[k]) {
                next[k] = got[k];
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        };
        const run = async () => {
          if (Date.now() - ZH_MEM.at > 300000) {
            ZH_MEM.at = Date.now();
            ZH_MEM.map = {};
          }
          /* 一次问 15 条：太多会被截断，这正是上一版漏翻的原因 */
          const CHUNK = 15;
          const got = {};
          const chunks = [];
          for (let i = 0; i < todo.length; i += CHUNK) chunks.push(todo.slice(i, i + CHUNK));
          for (const part of chunks) {
            if (!alive) return;
            const r = await zhAsk(part);
            Object.assign(got, r)
            Object.assign(ZH_MEM.map, r || {});
            absorb(r);
          }
          /* 还是漏的（模型少写、被限流）再补一轮，只补漏的部分 */
          const missing = todo.filter((x) => !got[x.name]);
          if (missing.length && alive) {
            await new Promise((r) => setTimeout(r, 1200));
            if (!alive) return;
            for (let i = 0; i < missing.length; i += CHUNK) {
              const r = await zhAsk(missing.slice(i, i + CHUNK));
              Object.assign(got, r);
              absorb(r);
            }
          }
        };
        run();
        return () => {
          alive = false;
        };
      }, [key]);
      return map;
    }

    const ZH_CSS = '.dsk-row .d.zh{color:rgba(214,224,236,.86)}';

    function denseRow(r) {
      if (!r) return null;
      const fullName = r.fullName || r.full_name || '';
      if (!fullName) return null;
      return {
        fullName,
        url: r.url || r.html_url || 'https://github.com/' + fullName,
        description: r.description || '',
        stars: r.stars != null ? r.stars : r.stargazers_count || 0,
        pushedAt: r.pushedAt || r.pushed_at || '',
        createdAt: r.createdAt || r.created_at || '',
        topics: r.topics || [],
        language: r.language || '',
        live: true,
      };
    }

    /** 去重。原来用 `arr.findIndex(...)` 在 1.6 万条上做，等于平方级扫描——
     *  面板一刷新就是上亿次比较，这才是"内存/CPU 突然顶上去"的主因之一。 */
    function uniqByFullName(rows) {
      const seen = new Set();
      const out = [];
      for (const r of rows || []) {
        const k = r && r.fullName;
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(r);
      }
      return out;
    }

    /** 1.6 万条 → 精简行只算一次。registry 对象是稳定的（只在加载时换），用 WeakMap 认它。 */
    const regRowsCache = new WeakMap();
    function regRowsOf(registry) {
      if (!registry || !Array.isArray(registry.plugins)) return [];
      const hit = regRowsCache.get(registry);
      if (hit) return hit;
      const rows = [];
      for (const p of registry.plugins) {
        const r = denseRow(p);
        if (r) rows.push(r);
      }
      regRowsCache.set(registry, rows);
      return rows;
    }

    /** 「新」只看建库 30 天内；「热门」看星。两者可以同时为真，显示时以星数为先。 */

    const DENSE_NEW_DAYS = 30;
    function denseBadge(row) {
      if (row.stars >= 20000) return 'hot';
      const dd = daysBetween(row.createdAt);
      if (Number.isFinite(dd) && dd <= DENSE_NEW_DAYS) return 'new';
      return null;
    }
    function denseBadgeTitle(row) {
      const dd = daysBetween(row.createdAt);
      const created = Number.isFinite(dd) ? '建库 ' + dd + ' 天前' : '建库时间未知';
      return created + ' · ' + (row.stars || 0) + ' 星 · 最后提交 ' + agoShort(row.pushedAt);
    }

    const DENSE_CSS = `
.dsk{position:relative;--dsk-fs:1.08;--dsk-a:.55;--dsk-fg:#e9eff6;--dsk-mut:#98a6b8;--dsk-dim:#6f7b89;
  --dsk-line:rgba(255,255,255,.075);--dsk-card:rgba(255,255,255,.035);--dsk-acc:#7aa2f7;
  height:100%;min-height:0;display:flex;flex-direction:column;gap:6px;padding:8px 10px 6px;
  color:var(--dsk-fg);background:rgba(9,13,20,var(--dsk-a));
  -webkit-backdrop-filter:blur(26px) saturate(1.2);backdrop-filter:blur(26px) saturate(1.2);}
.dsk[data-theme="light"]{--dsk-fg:#1b2430;--dsk-mut:#5a6675;--dsk-dim:#7c8797;
  --dsk-line:rgba(16,24,40,.10);--dsk-card:rgba(255,255,255,.72);--dsk-acc:#2f6fd0;
  background:rgba(250,251,253,calc(.55 + var(--dsk-a)*.42));}
.dsk-head{display:flex;align-items:baseline;gap:10px;padding:0 2px;flex:0 0 auto}
.dsk-head h1{font-size:calc(15px*var(--dsk-fs));font-weight:700;letter-spacing:.02em;margin:0}
.dsk-title{user-select:none;display:flex;align-items:baseline;gap:5px}
.dsk-src{font-family:inherit;font-weight:500;font-size:.64em;letter-spacing:.06em;white-space:nowrap;display:inline-flex;align-items:baseline}
.dsk-src i{font-style:normal;opacity:.35;padding:0 1px}
.dsk-src b{font-weight:600;opacity:.35;transition:opacity .15s,background .15s;cursor:pointer;padding:0 3px;border-radius:4px}
.dsk-src b:hover{opacity:.85;background:rgba(128,128,128,.14)}
.dsk-src b.on{opacity:1;color:var(--dsk-acc);background:rgba(128,128,128,.10)}
.dsk-src b.on:hover{background:rgba(128,128,128,.18)}
.dsk-head .sub{font-size:calc(10.4px*var(--dsk-fs));color:var(--dsk-dim)}
.dsk-head .sub b{color:#f2b263;font-weight:600}
.dsk-head .tools{margin-left:auto;display:flex;gap:6px;align-items:center}
.dsk-btn{border:1px solid var(--dsk-line);background:var(--dsk-card);color:var(--dsk-fg);
  border-radius:5px;padding:2px 8px;font-size:calc(10.8px*var(--dsk-fs));cursor:pointer}
.dsk-btn:hover{border-color:var(--dsk-acc)}
.dsk-btn[disabled]{opacity:.5;cursor:default}
.dsk-gear{padding:2px 7px}
.dsk-prefs{position:absolute;right:12px;top:40px;z-index:60;width:228px;border-radius:9px;
  box-shadow:0 10px 28px rgba(0,0,0,.45);background:rgba(18,23,32,.97);
  border:1px solid var(--dsk-line);background:rgba(12,17,24,.97);box-shadow:0 10px 30px rgba(0,0,0,.5);
  padding:8px;display:flex;flex-direction:column;gap:7px;font-size:11px;color:#e9eff6}
.dsk-prefs .pf{display:flex;align-items:center;gap:6px}
.dsk-prefs .pf>span{width:44px;color:#94a2b3;font-size:10.5px}
.dsk-prefs .seg{margin-left:auto;display:flex;border:1px solid rgba(255,255,255,.12);border-radius:5px;overflow:hidden}
.dsk-prefs .seg button{border:0;background:transparent;color:#c3ccd8;font-size:10.5px;padding:2px 7px;cursor:pointer}
.dsk-prefs .seg button.on{background:rgba(122,162,247,.28);color:#fff}
.dsk-off{display:flex;align-items:center;gap:9px;padding:4px 9px;border-radius:7px;flex:0 0 auto;
  border:1px solid rgba(227,192,123,.24);background:linear-gradient(90deg,rgba(227,192,123,.10),rgba(227,192,123,.02))}
.dsk-off .lb{font-size:calc(9.4px*var(--dsk-fs));letter-spacing:.12em;color:#e3c07b;
  border:1px solid rgba(227,192,123,.42);border-radius:3px;padding:0 5px;white-space:nowrap}
.dsk-off a{display:flex;align-items:baseline;gap:5px;text-decoration:none;color:inherit;white-space:nowrap}
.dsk-off a b{font-size:calc(11.2px*var(--dsk-fs));font-weight:600}
.dsk-off a i{font-style:normal;font-size:calc(9.8px*var(--dsk-fs));color:var(--dsk-dim)}
.dsk-main{flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr 1fr 1.02fr;grid-template-rows:minmax(0,1fr);gap:6px}
/* 搜索屏把「本地命中」和「GitHub 全站」合成一列，所以这里是两栏：结果 + 侧栏（原先是三栏） */
.dsk-main-search{grid-template-columns:2.3fr 1.02fr}
.dsk-col{display:flex;flex-direction:column;min-height:0;background:var(--dsk-card);
  border:1px solid var(--dsk-line);border-radius:8px;overflow:hidden}
.dsk-ch{display:flex;align-items:baseline;gap:6px;padding:4px 9px 3px;flex:0 0 auto;
  border-bottom:1px solid var(--dsk-line);background:linear-gradient(180deg,rgba(255,255,255,.05),transparent)}
.dsk-ch h2{font-size:calc(12px*var(--dsk-fs));font-weight:700;margin:0;letter-spacing:.03em}
.dsk-ch .k{font-size:calc(8.8px*var(--dsk-fs));letter-spacing:.08em;text-transform:uppercase;color:var(--dsk-dim)}
.dsk-ch .c{margin-left:auto;font-size:calc(9.6px*var(--dsk-fs));color:var(--dsk-dim);font-variant-numeric:tabular-nums}
.dsk-body{flex:1;min-height:0;overflow:auto}
.dsk-body::-webkit-scrollbar{width:5px}
.dsk-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:3px}
.dsk-row{display:grid;grid-template-columns:15px 1fr auto;gap:7px;padding:6px 9px 7px;text-decoration:none;color:inherit;content-visibility:auto;contain-intrinsic-size:auto 80px;
  border-bottom:1px solid rgba(255,255,255,.055)}
.dsk-row:hover{background:rgba(122,162,247,.10)}
.dsk-row .n{font-size:calc(9.2px*var(--dsk-fs));color:var(--dsk-dim);text-align:right;padding-top:1px;font-variant-numeric:tabular-nums}
.dsk-row .m{min-width:0;display:flex;flex-direction:column}
.dsk-row .t{display:flex;align-items:center;gap:4px;min-width:0}
.dsk-row .t b{font-size:calc(11.2px*var(--dsk-fs));font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsk-row .d{font-size:calc(10.4px*var(--dsk-fs));color:var(--dsk-mut);line-height:1.38;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dsk-row .x{display:flex;flex-wrap:wrap;gap:6px;margin-top:3px;font-size:calc(9px*var(--dsk-fs));color:var(--dsk-dim)}
.dsk-row .x u{text-decoration:none;opacity:.85}
.dsk-row .x .tag{background:rgba(255,255,255,.055);border-radius:3px;padding:0 4px}
.dsk-row .x .warn{color:#e0a35c}
.dsk-row .v{font-size:calc(9.5px*var(--dsk-fs));color:var(--dsk-dim);white-space:nowrap;padding-top:1px;font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:5px}
.dsk-star{border:0;background:transparent;color:var(--dsk-dim);cursor:pointer;font-size:calc(11px*var(--dsk-fs));line-height:1;padding:0 1px;opacity:.45;transition:opacity .12s,color .12s}
.dsk-cp{border:0;background:transparent;color:var(--dsk-dim);cursor:pointer;font-size:calc(10px*var(--dsk-fs));line-height:1;padding:0 2px;opacity:.4;transition:opacity .12s,color .12s}
.dsk-cp:hover{opacity:1;color:var(--dsk-acc)}
.dsk-cp.on{opacity:1;color:var(--dsk-acc)}
.dsk-row:hover .dsk-star{opacity:.9}
.dsk-star:hover{color:#ffc861;opacity:1}
.dsk-star.on{color:#ffc861;opacity:1}
    .dsk.solid{-webkit-backdrop-filter:none;backdrop-filter:none}
.dsk-b{font-style:normal;font-size:calc(8.2px*var(--dsk-fs));padding:1px 3px;border-radius:3px;border:1px solid;line-height:1.15}
.dsk-b-hot{color:#f2b263;border-color:rgba(242,178,99,.42);background:rgba(242,178,99,.12)}
.dsk-b-new{color:#7ee2a8;border-color:rgba(126,226,168,.42);background:rgba(126,226,168,.12)}
.dsk-side{display:flex;flex-direction:column;gap:6px;min-height:0;overflow:hidden}
.dsk-side>.ddp-col{flex:1 1 auto;min-height:0;overflow:auto;background:var(--dsk-card);border:1px solid var(--dsk-line);border-radius:8px;display:flex;flex-direction:column}
.dsk-watch{border:1px solid var(--dsk-line);border-radius:8px;background:var(--dsk-card);overflow:hidden;display:flex;flex-direction:column;flex:0 0 auto;min-height:112px;max-height:66%}
.dsk-grip{flex:0 0 auto;height:8px;display:flex;align-items:center;justify-content:center;cursor:ns-resize;background:transparent}
.dsk-grip::after{content:'';width:28px;height:2px;border-radius:2px;background:currentColor;opacity:.16}
.dsk-grip:hover::after{opacity:.45}
.dsk-watch.is-sized .dsk-grip::after{opacity:.4}
.dsk-wtabs{display:flex;flex-direction:column;min-height:0;flex:1 1 auto}
.dsk-wtabs>.ddp-watched{flex:1 1 auto;min-height:0}
.dsk-watch .ddp-wtabbar{flex:0 0 auto;padding:4px 8px 5px}
.dsk-watch .ddp-watched{padding:0;display:flex;flex-direction:column;min-height:0;flex:1}
.dsk-watch .ddp-watched-head{padding:4px 9px 2px;border-bottom:1px solid var(--dsk-line)}
.dsk-watch .ddp-watched-head span{display:none}
.dsk-watch .ddp-watched-add{padding:4px 8px;gap:5px;display:flex}
.dsk-watch .ddp-watched-input{font-size:calc(10.2px*var(--dsk-fs));padding:2px 6px}
.dsk-watch .ddp-watched-list{overflow:auto;overscroll-behavior:contain;flex:1 1 auto;min-height:0;scrollbar-width:thin}
/* 卡片高度算不出来时（父级高度不确定）兜个底：没手动拖过高度就按视口封顶，保证总能滚 */
.dsk-watch:not(.is-sized) .ddp-watched-list{max-height:min(52vh,520px)}
.dsk-watch .ddp-watched-list::-webkit-scrollbar{width:8px}
.dsk-watch .ddp-watched-list::-webkit-scrollbar-thumb{background:rgba(128,128,128,.35);border-radius:4px}
.dsk-watch .ddp-watched-list::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.55)}
.dsk-watch .ddp-watched-list::-webkit-scrollbar-track{background:transparent}
.dsk-watch .ddp-watched-row{padding:3px 9px}
.dsk-watch .ddp-watch-desc{display:none}
/* 「插件动态 / 我关注的」整页视图（tab==='watch'）：整张卡就是滚动区，别让它顶着窗口长 */
.dsk>.ddp-watch,.ddp-frame>.ddp-watch{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.dsk>.ddp-watch::-webkit-scrollbar,.ddp-frame>.ddp-watch::-webkit-scrollbar{width:8px}
.dsk>.ddp-watch::-webkit-scrollbar-thumb,.ddp-frame>.ddp-watch::-webkit-scrollbar-thumb{background:rgba(128,128,128,.35);border-radius:4px}
.dsk>.ddp-watch::-webkit-scrollbar-track,.ddp-frame>.ddp-watch::-webkit-scrollbar-track{background:transparent}
.dsk-bottom{flex:0 0 auto;display:flex;gap:8px;min-height:0}
.dsk-oth{flex:1 1 auto;min-width:0;height:246px;display:flex;flex-direction:column;background:var(--dsk-card);
  border:1px solid rgba(181,140,240,.24);border-radius:8px;overflow:hidden}
.dsk-oth .dsk-ch{background:linear-gradient(180deg,rgba(181,140,240,.13),transparent);border-bottom-color:rgba(181,140,240,.2)}
.dsk-oth .dsk-ch h2{color:#cbb3f2}
.dsk-ogrid{flex:1;min-height:0;display:grid;grid-template-columns:repeat(3,1fr);gap:2px 10px;align-content:start;overflow:hidden}
.dsk-ogrid-2{grid-template-columns:repeat(2,1fr)}
.dsk-offcard{flex:0 0 34%;display:flex;flex-direction:column;height:246px;background:var(--dsk-card);
  border:1px solid rgba(214,178,94,.30);border-radius:8px;overflow:hidden}
.dsk-offcard .dsk-ch{background:linear-gradient(180deg,rgba(214,178,94,.13),transparent);border-bottom-color:rgba(214,178,94,.24)}
.dsk-offcard .dsk-ch h2{color:#e8cd8f}
.dsk-oc{display:grid;grid-template-columns:13px 1fr;gap:5px;padding:2px 9px;text-decoration:none;color:inherit}
.dsk-oc:hover{background:rgba(181,140,240,.10)}
.dsk-oc .n{font-size:calc(9px*var(--dsk-fs));color:var(--dsk-dim);text-align:right;padding-top:1px}
.dsk-oc .m{min-width:0;display:flex;flex-direction:column}
.dsk-oc b{font-size:calc(11px*var(--dsk-fs));font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsk-oc i{font-style:normal;font-size:calc(9.2px*var(--dsk-fs));color:var(--dsk-dim);font-variant-numeric:tabular-nums}
.dsk-oc s{text-decoration:none;font-size:calc(10px*var(--dsk-fs));color:var(--dsk-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dsk-foot{flex:0 0 auto;display:flex;gap:10px;font-size:calc(9.2px*var(--dsk-fs));color:var(--dsk-dim);padding:0 2px}
.dsk-empty{padding:10px 9px;font-size:calc(10.4px*var(--dsk-fs));color:var(--dsk-dim)}
`;

    function DenseRowView(props) {
      const p = props.p;
      const badge = denseBadge(p);
      const zhLive = useZhLive();
      const zhText = (props.zh && props.zh[p.fullName]) || zhLive.get(p.fullName) || '';
      const desc = zhText || p.description || '';
      /* 只翻真的画出来的行：翻页、搜索、推荐都走这一条路 */
      useEffect(() => {
        requestZh(p.fullName, p.description);
      }, [p.fullName, p.description]);
      const isWatch = !!(props.watched && props.watched[String(p.fullName).toLowerCase()]);
      const cmd = installCmd(p);
      const [copied, setCopied] = useState(false);
      /* 点这一行去哪：按「这一列是从哪来的」决定。
         N 列里点开当然去 npm；G 列去 GitHub；两边都有的行，行尾另有 G / N 两个小链接，
         想跳另一边直接点那个，不用先猜。 */
      const linkG = ghPageOf(p);
      const linkN = npmPageOf(p);
      const viaNpm = props.via === 'npm' || p.badge === 'N' || (p.source === 'npm' && !p.badge);
      const href = (viaNpm ? linkN || linkG : linkG || linkN) || p.url || undefined;
      /* 搜全站搜出来的软件不一定有 npm 包，别给一个复制了也装不上的按钮 */
      const installBtn =
        p.isPlugin === false
          ? null
          : h(
              'button',
              {
                className: 'dsk-cp' + (copied ? ' on' : ''),
                title: copied ? '已复制：' + cmd : '复制安装命令：' + cmd,
                onClick: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  copyText(cmd);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                },
              },
              copied ? '✓' : '装',
            );
      return h(
        'a',
        { className: 'dsk-row', href, target: '_blank', rel: 'noreferrer', title: desc || p.fullName },
        h('span', { className: 'n' }, String(props.idx + 1)),
        h(
          'span',
          { className: 'm' },
          h(
            'span',
            { className: 't' },
            h('b', null, p.displayName || p.fullName),
            p.badge
              ? h(
                  'i',
                  {
                    className: 'dsk-sb',
                    title:
                      p.badge === 'G'
                        ? '只在 GitHub：npm 上没有同名包'
                        : p.badge === 'N'
                          ? '只在 npm：仓库没进 GitHub 全量（或压根没写仓库地址）'
                          : '两边都有：元数据取 GitHub，装的时候用 npm 包名',
                  },
                  p.badge,
                )
              : null,
            p.isPlugin === false
              ? h(
                  'i',
                  {
                    className: 'dsk-sb is-soft',
                    title: '不是 DSH 插件：不进插件目录，也没有 npm 包可装，点开去 GitHub 看',
                  },
                  '非插件',
                )
              : null,
            p.srcTag === 'github'
              ? h(
                  'i',
                  {
                    className: 'dsk-sb is-src',
                    title: '来源：GitHub 全站实时搜索（本地插件目录里没有它）',
                  },
                  '全站',
                )
              : null,
            badge === 'hot' ? h('i', { className: 'dsk-b dsk-b-hot', title: denseBadgeTitle(p) }, '热门') : null,
            badge === 'new' ? h('i', { className: 'dsk-b dsk-b-new', title: denseBadgeTitle(p) }, '新') : null,
          ),
          h('span', zhText ? { className: 'd zh' } : { className: 'd' }, cleanText(desc).slice(0, 150) || '这个作者还没有写简介呢'),
          h(
            'span',
            { className: 'x' },
            p.language ? h('u', null, p.language) : null,
            p.pushedAt ? h('u', null, '更新 ' + agoShort(p.pushedAt)) : null,
            (p.topics || [])
              .filter((t) => !/^(dsh-plugin|dsh|plugin|plugins|harness)$/i.test(String(t).trim()))
              .slice(0, 2)
              .map((t) => h('u', { key: t, className: 'tag' }, String(t).trim())),
            p.archived ? h('u', { className: 'warn' }, '已归档') : null,
            linkG && linkN
              ? h(
                  'span',
                  { className: 'dsk-ln' },
                  h(
                    'a',
                    {
                      className: 'dsk-lk',
                      href: linkG,
                      target: '_blank',
                      rel: 'noreferrer',
                      title: '在 GitHub 打开仓库',
                      onClick: (e) => e.stopPropagation(),
                    },
                    'G',
                  ),
                  h(
                    'a',
                    {
                      className: 'dsk-lk',
                      href: linkN,
                      target: '_blank',
                      rel: 'noreferrer',
                      title: '在 npm 打开包页',
                      onClick: (e) => e.stopPropagation(),
                    },
                    'N',
                  ),
                )
              : null,
          ),
        ),
        h(
          'span',
          { className: 'v' },
          props.metric,
          installBtn,
          h(
            'button',
            {
              className: 'dsk-star' + (isWatch ? ' on' : ''),
              title: isWatch ? '取消关注' : '加入「我关注的」，之后有更新会提醒',
              onClick: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (props.onWatch) props.onWatch(p.fullName, isWatch);
              },
            },
            isWatch ? '★' : '☆',
          ),
          props.onDismiss
            ? h(
                'button',
                {
                  className: 'dsk-no',
                  title: '不感兴趣（本地记住，不再推）',
                  onClick: (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    props.onDismiss(p.fullName);
                  },
                },
                '×',
              )
            : null,
        ),
      );
    }

    function DenseCol(props) {
      return h(
        'section',
        { className: 'dsk-col' },
        h(
          'div',
          { className: 'dsk-ch' },
          h('h2', null, props.title),
          props.kicker ? h('span', { className: 'k' }, props.kicker) : null,
          h('span', { className: 'c' }, props.hint || String((props.rows || []).length)),
        ),
        h(
          'div',
          { className: 'dsk-body' },
          (props.rows || []).length
            ? props.rows.map((p, i) => h(DenseRowView, { key: p.fullName, p, idx: i, via: props.via, metric: props.metric(p), zh: props.zh, watched: props.watched, onWatch: props.onWatch }))
            : h('div', { className: 'dsk-empty' }, props.empty || '这一栏暂时没有内容。'),
        ),
      );
    }

    function DensePrefs(props) {
      const prefs = props.prefs;
      const seg = (key, options) =>
        h(
          'div',
          { className: 'seg' },
          options.map((o) =>
            h(
              'button',
              {
                key: String(o.v),
                className: (prefs[key] === o.v ? 'on ' : '') + '',
                onClick: () => props.onChange(Object.assign({}, prefs, { [key]: o.v })),
              },
              o.t,
            ),
          ),
        );
      return h(
        'div',
        { className: 'dsk-prefs' },
        h('div', { className: 'pf' }, h('span', null, '字号'), seg('scale', [
          { v: DENSE_SCALES[0], t: '紧凑' },
          { v: DENSE_SCALES[1], t: '标准' },
          { v: DENSE_SCALES[2], t: '宽松' },
        ])),
        h('div', { className: 'pf' }, h('span', null, '浓度'), seg('alpha', [
          { v: DENSE_ALPHAS[0], t: '透' },
          { v: DENSE_ALPHAS[1], t: '中' },
          { v: DENSE_ALPHAS[2], t: '实' },
        ])),
        h('div', { className: 'pf' }, h('span', null, '磨砂'), seg('blur', [
          { v: true, t: '开' },
          { v: false, t: '关（省内存）' },
        ])),
        h('div', { className: 'pf' }, h('span', null, '主题'), seg('theme', [
          { v: 'auto', t: '跟随' },
          { v: 'dark', t: '深' },
          { v: 'light', t: '浅' },
        ])),
      );
    }

    /**
     * 咨询页：把「已装了什么 + 榜单元数据」拼进问题，交给宿主调模型。
     * 跟旧版 AskPanel 的区别只在排版——它独占整块面板，不再挤在第四列里。
     * seed 是搜索框带过来的那句话：只塞进输入框，不自动发送（用户还能改）。
     */
    function ConsultPage(props) {
      const d = props.d;
      const c = d.consult;
      const seed = props.seed || '';
      useEffect(() => {
        if (seed) c.setQ(seed);
        /* seed 变了（比如又点另一个常用词）才覆盖，用户自己打的字不受影响 */
      }, [seed]);
      return h(
        'div',
        { className: 'dsk-consult' },
        h(
          'div',
          { className: 'dsk-consult-h' },
          h('button', { className: 'dsk-back', onClick: props.onBack, title: '回到列表（搜索词还在）' }, '← 返回列表'),
          h('span', { className: 'dsk-consult-t' }, '问模型'),
          h('span', { className: 'dsk-consult-s' }, '基于全量目录和你的工作区画像回答，不联网找新插件'),
        ),
        h(AskPanel, { d: d }),
        h(
          'div',
          { className: 'dsk-askhint' },
          '想按关键词筛目录而不是问模型？',
          h(
            'button',
            {
              onClick: () => {
                if (seed) setSearchQuery(seed);
                setConsult(false);
              },
            },
            '改成搜索「' + (seed ? (seed.length > 12 ? seed.slice(0, 12) + '…' : seed) : '当前词') + '」',
          ),
        ),
      );
    }

    function DensePanel() {
      const d = useDailyData();
      const w = useWatch();
      const sq = useSearchQuery();
      const cq = useConsult();
      const src = useSource();
      const [npmReload, setNpmReload] = useState(0);
      /* ∩ 屏改用全量数据（.all）之后，npm 榜单只在 N 屏要，星数采样也不再需要单独拉 */
      const npm = useNpmSource(src === 'npm' ? npmReload : 0, src === 'npm');
      const ghTop = useGhTop(0, false);
      const [tab, setTab] = useState('today');
      const [prefs, setPrefs] = useState(() => readDensePrefs());
      const [showPrefs, setShowPrefs] = useState(false);

      useEffect(() => {
        ensureDdpCss();
        ensureWatchCss();
      }, []);

      const change = (next) => {
        setPrefs(next);
        writeDensePrefs(next);
      };

      const stale = d.registry ? Math.round(daysBetween(d.registry.meta && d.registry.meta.generatedAt) || 0) : null;
      const v = d.view;
      const npmTerms = useMemo(() => {
        const g = sceneById(v.scene);
        return g ? sceneTerms(g) : searchTerms(sq);
      }, [sq, v.scene]);
      const npmView = useMemo(() => npmBuckets(npm.items, npmTerms), [npm.items, npmTerms]);
      /* ∩ 屏：GitHub 星数采样 × npm 名单，三桶（只在 G / 两边 / 只在 N） */
      /* 旧的星数采样 ∩ 三桶（GH_TOP_URL）留作兜底，0.2.0 的 ∩ 屏走合并后的全量 */
      const ix = useMemo(() => intersectBuckets(ghTop.items, npm.items, npmTerms), [ghTop.items, npm.items, npmTerms]);
      /* 0.2.0 全量屏：GitHub 1000 + npm 2500 一次拉回本地，三桶并列，行上带 G / G∩N / N 角标。
         全量数组只在模块级 store 里，进 state 的只有合并后的三桶（也是引用，不复制）。 */
      const [allReload, setAllReload] = useState(0);
      const all = useAllData(allReload, true);
      const dlMap = useAllDl(src === 'both' || v.searching, !!(all.npm && all.npm.items && all.npm.items.length));
      const merged = useMemo(
        () => mergeAll(all.gh && all.gh.items, all.npm && all.npm.items, npmTerms, { dl: dlMap }),
        [all.gh, all.npm, npmTerms, dlMap],
      );
      const hits = useMemo(() => allHits(merged, npmTerms, 90), [merged, npmTerms]);
      /* N 屏里点开默认去 npm；同一个包 GitHub 全量里也有的话打个 G∩N，
         行尾还会多出 G / N 两个小标，想跳哪边点哪个。 */
      const ghKeys = useMemo(() => {
        const s = new Set();
        for (const r of (all.gh && all.gh.items) || []) {
          const k = allKeyOf(denseRow(r));
          if (k) s.add(k);
        }
        return s;
      }, [all.gh]);
      const npmTagged = useMemo(() => {
        const tag = (r) => Object.assign({}, r, { badge: ghKeys.has(allKeyOf(r)) ? 'G∩N' : 'N' });
        return {
          total: npmView.total,
          date: npmView.date.map(tag),
          hot: npmView.hot.map(tag),
          kept: npmView.kept.map(tag),
        };
      }, [npmView, ghKeys]);
      const allBusy = all.status === 'loading' || all.status === 'error';
      /* 猜你喜欢：勾选的会话 → 宿主扫描 → 模型出需求 → 本地目录检索 */
      const [sessPick, setSessPick] = useState(() => readPick());
      const [sugReload, setSugReload] = useState(0);
      const sug = useSuggest(true, sugReload, sessPick);
      const [dismiss, setDismiss] = useState(() => readDismiss());
      const pool = useMemo(() => suggestPool(all.gh && all.gh.items, all.npm && all.npm.items), [all.gh, all.npm]);
      const sugRows = useMemo(() => matchNeeds(sug.needs, pool, { limit: 5, skip: dismiss }), [sug.needs, pool, dismiss]);
      const onDismiss = (name) => {
        const next = Object.assign({}, dismiss, { [name]: Date.now() });
        setDismiss(next);
        writeDismiss(next);
      };
      const changePick = (list) => {
        setSessPick(list);
        writePick(list);
      };
      /* 下载量接口会限流（429），取不到时 hot 列退回 npm 自己的相关度，kicker 也跟着变，别撒谎 */
      const npmHasDl = useMemo(() => (npm.items || []).some((r) => Number(r.downloads) > 0), [npm.items]);
      const rs = useRemoteSearch(sq, v.scene);
      /* 远端搜索结果里也可能带出官方仓库，跟本地那几列一样剔掉 */
      const rsRows = useMemo(() => (rs.items || []).filter((r) => !isOfficialRow(r)), [rs.items]);
      /* 搜索屏一列到底：本地命中在前，GitHub 全站补在后，同一个仓库只留一条 */
      const searchRows = useMemo(() => searchFeed(hits, rsRows), [hits, rsRows]);
      const searchLocalN = useMemo(() => searchRows.filter((r) => r.srcTag === 'local').length, [searchRows]);
      const searchRemoteN = searchRows.length - searchLocalN;
      const localRows = useMemo(() => {
        const seen = {};
        const out = [];
        for (const g of [v.starsTop, v.newTop, v.actTop]) {
          for (const r of g || []) {
            if (!r || !r.fullName || seen[r.fullName]) continue;
            seen[r.fullName] = 1;
            out.push(r);
          }
        }
        return out.slice(0, 30);
      }, [v]);
      const official = v.official || [];
      const others = v.others || [];
      const zhItems = useMemo(() => {
        const all = [];
        for (const group of [v.starsTop, v.newTop, v.actTop, v.others, v.official]) {
          for (const r of group || []) {
            if (r && r.fullName) all.push({ name: r.fullName, desc: r.description || '' });
          }
        }
        const seen = {};
        return all.filter((x) => {
          if (seen[x.name]) return false;
          seen[x.name] = true;
          return true;
        });
      }, [v]);
      const zh = useZh(zhItems);
      const watchedMap = useMemo(() => {
        const m = {};
        for (const it of w.watched || []) {
          if (it && it.repo) m[String(it.repo).toLowerCase()] = true;
        }
        return m;
      }, [w.watched]);
      const toggleWatch = (name, on) => {
        w.edit(on ? 'remove' : 'add', name);
      };

      let theme = prefs.theme;
      if (theme === 'auto') {
        let light = false;
        try {
          const root = document.documentElement;
          const attr = (root.getAttribute('data-theme') || root.getAttribute('data-color-scheme') || '').toLowerCase();
          if (attr.indexOf('light') >= 0) light = true;
          else if (attr.indexOf('dark') >= 0) light = false;
          else light = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
        } catch (err) {
          light = false;
        }
        theme = light ? 'light' : 'dark';
      }

      const style = {
        ['--dsk-fs']: String(prefs.scale),
        ['--dsk-a']: String(prefs.alpha),
      };

      const now = new Date();
      const stamp =
        now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') +
        ' ' + '日一二三四五六'[now.getDay()];

      return h(
        'div',
        { className: 'dsk' + (prefs.blur === false ? ' solid' : ''), 'data-theme': theme, style },
        h(
          'div',
          { className: 'dsk-head' },
          h(
            'h1',
            { className: 'dsk-title', title: 'G 只看 GitHub · ∩ 两边对照 · N 只看 npm' },
            '每日推送',
            h(
              'small',
              { className: 'dsk-src' },
              h(
                'b',
                {
                  className: src === 'gh' ? 'on' : '',
                  title: 'G：只看 GitHub',
                  onClick: (e) => {
                    e.stopPropagation();
                    setSource('gh');
                  },
                },
                'G',
              ),
              h('i', null, '/'),
              h(
                'b',
                {
                  className: src === 'both' ? 'on' : '',
                  title: '∩：GitHub 与 npm 两边对照',
                  onClick: (e) => {
                    e.stopPropagation();
                    setSource('both');
                  },
                },
                '∩',
              ),
              h('i', null, '/'),
              h(
                'b',
                {
                  className: src === 'npm' ? 'on' : '',
                  title: 'N：只看 npm',
                  onClick: (e) => {
                    e.stopPropagation();
                    setSource('npm');
                  },
                },
                'N',
              ),
            ),
          ),
          src === 'npm'
            ? h(
                'span',
                { className: 'sub' },
                npm.status === 'loading'
                  ? 'npm 数据取回中…'
                  : npm.status === 'error'
                    ? 'npm 取不到（' + npm.error + '）· 点刷新重试'
                    : 'npm · 关键词 dsh-plugin · ' + npmView.total + ' 个包' +
                      (npmTerms.length ? ' · 已按当前搜索筛过' : '') +
                      (npm.enriching ? ' · 下载量补全中…' : ''),
              )
            : src === 'both'
              ? h(
                  'span',
                  { className: 'sub' },
                  all.status === 'loading' && !merged.ghTotal && !merged.npmTotal
                    ? '正在取两边全量（首次约 10 秒）…'
                    : 'GitHub ' + merged.ghTotal + ' · npm ' + merged.npmTotal + ' · 两边都有 ' + merged.bothCount +
                      (npmTerms.length ? ' · 已按当前搜索筛过' : '') +
                      (all.gh && all.gh.error ? ' · G 侧 ' + all.gh.error : '') +
                      (all.npm && all.npm.error ? ' · N 侧 ' + all.npm.error : ''),
                )
              : h(
                'span',
                { className: 'sub' },
                v.searching
                  ? (v.scene ? '分类「' + ((sceneById(v.scene) || {}).label || v.scene) + '」' : '搜索「' + sq.trim() + '」') +
                    ' · 共 ' + searchRows.length + ' 条（本地 ' + searchLocalN +
                    (rs.status === 'loading' ? ' · GitHub 搜索中…' : rs.status === 'error' ? ' · GitHub 失败' : ' · GitHub ' + searchRemoteN) +
                    '）'
                  : '收录 ' + (v.total || '—') + ' 个旧榜单仓库 · 三榜各 15 · 官方已剔除 · ',
                v.searching
                  ? null
                  : stale != null && stale > 2
                    ? h(
                        'b',
                        { title: '旧榜单文件（dsh-recommend）最后一次生成是 ' + stale + ' 天前，三榜数据取自 GitHub 实时搜索，不受影响' },
                        '旧榜单快照 ' + stale + ' 天未更新（三榜为实时）',
                      )
                    : h('b', null, '榜单更新 ' + (stale == null ? '—' : stale + ' 天前')),
              ),
          h(
            'div',
            { className: 'tools' },
            h('span', { className: 'sub' }, stamp),
            h(
              'button',
              {
                className: 'dsk-btn',
                onClick:
                  src === 'gh'
                    ? d.reload
                    : src === 'both'
                      ? () => {
                          setNpmReload((x) => x + 1);
                          setAllReload((x) => x + 1);
                        }
                      : () => setNpmReload((x) => x + 1),
                disabled: src === 'gh' ? d.loading : src === 'both' ? all.status === 'loading' : npm.status === 'loading',
              },
              (src === 'gh' ? d.loading : src === 'both' ? all.status === 'loading' : npm.status === 'loading') ? '刷新中' : '刷新',
            ),
            h('button', { className: 'dsk-btn dsk-gear', title: '显示设置', onClick: () => setShowPrefs(!showPrefs) }, '⚙'),
          ),
        ),
        showPrefs ? h(DensePrefs, { prefs, onChange: change }) : null,
        showPrefs ? h(TokenBox, { onChange: () => setAllReload((x) => x + 1) }) : null,
        showPrefs ? h(ScanBox, { pick: sessPick, onChange: changePick }) : null,

        d.error ? h('div', { className: 'ddp-fail' }, '榜单数据加载失败：' + d.error) : null,

        cq.open
          ? h(ConsultPage, { d: d, seed: cq.seed, onBack: () => setConsult(false) })
          : src === 'both'
          ? h(
              'div',
              { className: 'dsk-main' },
              h(AllCol, {
                title: '只在 GitHub',
                kicker: 'github only · G',
                rows: merged.ghOnly,
                hint: String(merged.ghOnlyCount),
                metric: (p) => fmtStars(p.stars),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  all.gh && all.gh.error && !merged.ghTotal
                    ? 'GitHub 取不到（' + all.gh.error + '）。npm 那两列照常可用，点上面的刷新重试。'
                    : allBusy
                      ? '正在取 GitHub 全量…'
                      : '全量里没有只在 GitHub 的了。',
              }),
              h(AllCol, {
                title: '两边都有',
                kicker: 'github ∩ npm',
                rows: merged.both,
                hint: String(merged.bothCount),
                metric: (p) => fmtStars(p.stars),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  allBusy
                    ? '正在对照两边…'
                    : all.gh && all.gh.error
                      ? 'GitHub 取不到（' + all.gh.error + '），没法对照。'
                      : all.npm && all.npm.error
                        ? 'npm 取不到（' + all.npm.error + '），没法对照。'
                        : '这一批里没有两边都有的。',
              }),
              h(AllCol, {
                title: '只在 npm',
                kicker: 'npm only · N',
                rows: merged.npmOnly,
                hint: String(merged.npmOnlyCount),
                via: 'npm',
                metric: (p) => npmNum(p.downloads),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  all.npm && all.npm.error && !merged.npmTotal
                    ? 'npm 取不到（' + all.npm.error + '）。GitHub 那两列照常可用，点上面的刷新重试。'
                    : allBusy
                      ? '正在取 npm 全量…'
                      : 'npm 名单都落在 GitHub 全量里了。',
              }),
              h(
                'div',
                { className: 'dsk-side' },
                h(SuggestPanel, {
                    st: sug,
                    rows: sugRows,
                    onRefresh: () => setSugReload((x) => x + 1),
                    onDismiss,
                    zh,
                    watched: watchedMap,
                    onWatch: toggleWatch,
                  }),
                h(WatchCard, { w }),
              ),
            )
          : src === 'npm'
          ? h(
              'div',
              { className: 'dsk-main' },
              h(DenseCol, {
                title: '最新发布',
                kicker: 'by publish date',
                rows: npmTagged.date,
                hint: '15',
                via: 'npm',
                metric: (p) => agoShort(p.date),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  npm.status === 'loading'
                    ? '正在取 npm…'
                    : npm.status === 'error'
                      ? 'npm 取不到（' + npm.error + '）。点上面的刷新重试。'
                      : '没有符合条件的包。',
              }),
              h(DenseCol, {
                title: '最常被用',
                kicker: npmHasDl ? 'by weekly downloads' : 'by npm relevance',
                rows: npmTagged.hot,
                hint: '15',
                via: 'npm',
                metric: (p) => (npmHasDl ? npmNum(p.downloads) : String(Math.round(Number(p.relevance) || 0))),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  npm.status === 'loading'
                    ? '正在取 npm…'
                    : npm.status === 'error'
                      ? 'npm 取不到（' + npm.error + '）。点上面的刷新重试。'
                      : '没有符合条件的包。',
              }),
              h(DenseCol, {
                title: 'npm 推荐',
                kicker: 'by npm relevance',
                rows: npmTagged.kept,
                hint: '15',
                via: 'npm',
                metric: (p) => (p.relevance ? String(Math.round(p.relevance)) : '—'),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  npm.status === 'loading'
                    ? '正在取 npm…'
                    : npm.status === 'error'
                      ? 'npm 取不到（' + npm.error + '）。点上面的刷新重试。'
                      : '没有符合条件的包。',
              }),
              h(
                'div',
                { className: 'dsk-side' },
                h(SuggestPanel, {
                    st: sug,
                    rows: sugRows,
                    onRefresh: () => setSugReload((x) => x + 1),
                    onDismiss,
                    zh,
                    watched: watchedMap,
                    onWatch: toggleWatch,
                  }),
                h(WatchCard, { w }),
              ),
            )
          : tab === 'watch'
          ? h(WatchPanel, { w })
          : v.searching
          ? h(
              'div',
              { className: 'dsk-main dsk-main-search' },
              h(AllCol, {
                title: '搜索结果',
                kicker:
                  '本地 ' + searchLocalN +
                  (rs.status === 'loading'
                    ? ' · github 搜索中…'
                    : rs.status === 'error'
                      ? ' · github 失败'
                      : ' · GitHub ' + searchRemoteN),
                rows: searchRows,
                hint: String(searchRows.length),
                metric: (p) => (p.badge === 'N' ? npmNum(p.downloads) : p.stars == null ? '—' : '★' + fmtStars(p.stars)),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty:
                  rs.status === 'loading' || (all.status === 'loading' && !hits.length)
                    ? '正在搜…'
                    : remoteEmptyText(rs),
              }),
              /* 被限流时别只让人等：一键把 ⚙ 里的令牌框打开 */
              rs.status === 'error' && rs.error === 'rate_limited'
                ? h(
                    'div',
                    { className: 'dsk-askhint', style: { gridColumn: '1 / -1' } },
                    '未登录时 GitHub 搜索只有 10 次/分——填个令牌是 30 次/分，全量也能从 660 条翻到 1000 条。',
                    h('button', { onClick: () => setShowPrefs(true) }, '去填令牌'),
                  )
                : null,
              h(
                'div',
                { className: 'dsk-side' },
                h(SuggestPanel, {
                    st: sug,
                    rows: sugRows,
                    onRefresh: () => setSugReload((x) => x + 1),
                    onDismiss,
                    zh,
                    watched: watchedMap,
                    onWatch: toggleWatch,
                  }),
                h(WatchCard, { w }),
              ),
            )
          : h(
              'div',
              { className: 'dsk-main' },
              h(DenseCol, {
                title: '星数榜',
                kicker: 'by stars',
                rows: v.starsTop || [],
                hint: '15',
                metric: (p) => '★' + fmtStars(p.stars),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty: v.searching ? '没搜到相关插件。' : d.loading ? '正在取数据…' : '还没有数据。',
              }),
              h(DenseCol, {
                title: '新建榜',
                kicker: 'newest',
                rows: v.newTop || [],
                hint: '15',
                metric: (p) => agoShort(p.createdAt),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty: v.searching ? '没搜到相关插件。' : d.loading ? '正在取数据…' : '这一窗里没有新仓库。',
              }),
              h(DenseCol, {
                title: '活跃榜',
                kicker: 'recently pushed',
                rows: v.actTop || [],
                hint: '15',
                metric: (p) => agoShort(p.pushedAt),
                zh,
                watched: watchedMap,
                onWatch: toggleWatch,
                empty: v.searching ? '没搜到相关插件。' : d.loading ? '正在取数据…' : '这一窗里没有刚提交的仓库。',
              }),
              h(
                'div',
                { className: 'dsk-side' },
                h(SuggestPanel, {
                    st: sug,
                    rows: sugRows,
                    onRefresh: () => setSugReload((x) => x + 1),
                    onDismiss,
                    zh,
                    watched: watchedMap,
                    onWatch: toggleWatch,
                  }),
                h(WatchCard, { w }),
              ),
            ),

        /* 搜不到时别让人干瞪眼：给一条「问模型」的路，词原样带过去 */
        v.searching && !hits.length && rs.status !== 'loading'
          ? h(
              'div',
              { className: 'dsk-askhint' },
              '全量目录里没有命中「' + sq.trim() + '」。',
              h('button', { onClick: () => setConsult(true, sq) }, '把这个词问给模型'),
            )
          : null,

        h(
          'div',
          { className: 'dsk-bottom' },
          h(
          'div',
          { className: 'dsk-offcard' },
          h(
            'div',
            { className: 'dsk-ch' },
            h('h2', null, '官方仓库'),
            h('span', { className: 'k' }, 'deepseek-ai · 单独追踪'),
            h('span', { className: 'c' }, official.length + ' 个'),
          ),
          h(
            'div',
            { className: 'dsk-ogrid dsk-ogrid-2' },
            official.length
              ? official.map((o, i) =>
                  h(
                    'a',
                    { className: 'dsk-oc', key: o.fullName, href: o.url, target: '_blank', rel: 'noreferrer', title: (zh && zh[o.fullName]) || o.description || o.fullName },
                    h('span', { className: 'n' }, String(i + 1)),
                    h(
                      'span',
                      { className: 'm' },
                      h('b', null, o.fullName),
                      h('i', null, '★' + fmtStars(o.stars) + ' · ' + agoShort(o.pushedAt)),
                      h('s', null, cleanText((zh && zh[o.fullName]) || o.description || '').slice(0, 88) || '作者还没写简介'),
                    ),
                  ),
                )
              : h('div', { className: 'dsk-empty' }, '没取到官方仓库。'),
          ),
        ),
          h(
          'div',
          { className: 'dsk-oth' },
          h(
            'div',
            { className: 'dsk-ch' },
            h('h2', null, '其他项目（非插件）'),
            h('span', { className: 'k' }, 'software · tools · lists'),
            h('span', { className: 'c' }, others.length + ' 个'),
          ),
          h(
            'div',
            { className: 'dsk-ogrid' },
            others.length
              ? others.map((p, i) =>
                  h(
                    'a',
                    { className: 'dsk-oc', key: p.fullName, href: p.url, target: '_blank', rel: 'noreferrer', title: (zh && zh[p.fullName]) || p.description || p.fullName },
                    h('span', { className: 'n' }, String(i + 1)),
                    h(
                      'span',
                      { className: 'm' },
                      h('b', null, p.fullName),
                      h('i', null, '★' + fmtStars(p.stars) + ' · ' + agoShort(p.pushedAt)),
                      h('s', null, cleanText((zh && zh[p.fullName]) || p.description || '').slice(0, 56) || '作者还没写简介'),
                    ),
                  ),
                )
              : h('div', { className: 'dsk-empty' }, '这一窗没有非插件项目。'),
          ),
        ),
        ),

        h(
          'div',
          { className: 'dsk-foot' },
          v.searching
            ? [
                h('span', { key: 'a' }, '本地命中在前 · GitHub 全站补在后（插件和软件都搜）· 角标是来源'),
                h(
                  'span',
                  { key: 'b' },
                  rs.rate && rs.rate.remaining != null
                    ? '本次额度剩 ' + rs.rate.remaining + (rs.rate.hasToken ? '（带令牌）' : '（未登录，10 次/分）')
                    : '未登录搜索 10 次/分',
                ),
                h('span', { key: 'c' }, '结果由宿主缓存 10 分钟'),
                all.fetchedAt ? h('span', { key: 't' }, allStamp(all.fetchedAt)) : null,
              ]
            : [
                h('span', { key: 'a' }, '数据 GitHub 全量 + npm 全量 + 旧榜单'),
                h('span', { key: 'b' }, 'G 只在 GitHub · G∩N 两边都有 · N 只在 npm'),
                h('span', { key: 'c' }, '官方只在顶部条，不进任何榜'),
                all.fetchedAt ? h('span', { key: 't' }, allStamp(all.fetchedAt)) : null,
                h('span', { key: 'd' }, all.hasToken ? '已带令牌' : '未登录（搜索 10 次/分）'),
              ],
        ),
      );
    }
    const NAV_ICON = (props) => {
      const size = (props && props.size) || 16;
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 5, width: 18, height: 16, rx: 3 }),
        h('path', { d: 'M8 3v4M16 3v4M3 10h18' }),
        h('path', { d: 'M12 13v4M10 15h4' }),
      );
    };

    /** 主区域面板：骨架阶段渲染三栏看板，否则渲染完整内容版。*/
    /* 搜索框挂在最外层，三个版式（骨架 / 紧凑 / 普通）共用同一个输入框；
       外层必须是 flex 列且 height:100%，否则 .dsk 这类 height:100% 的容器会塌成 0。 */
    const PANEL_WRAP = { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' };
    const PANEL_BODY = { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' };

    const DailyPushPanel = () =>
      h(
        'div',
        { style: PANEL_WRAP },
        h(SearchBar),
        h(
          'div',
          { style: PANEL_BODY },
          DENSE_MODE
            ? h(DensePanel)
            : FRAME_MODE
              ? h(FramePanel)
              : h('div', { className: 'ddp-main' }, h(DailyPushTab)),
        ),
      );

    return {
      __test: { zhIntro, cleanText, FramePanel, FrameB, WireBand, LeadBlock, ListBlock, AskPanel, WatchPanel, WatchList, UpdateNotes, useDailyData, buildConsultQuestion, scoreRepo, W_STAR, W_ACT, W_NEW, DensePanel, DenseCol, DenseRowView, denseRow, looksLikeDshPlugin, LEXICON, expandWeighted, searchTerms, matchScore, applySearch, SearchBar, setSearchQuery, getSearchQuery: () => searchQuery, SCENE_PRIMARY, sceneById, sceneTerms, setScene, getScene: () => sceneId, useRemoteSearch, englishTerms, remoteEmptyText, npmBuckets, npmFilter, npmNum, setSource, useSource, useNpmSource, getSource: () => srcMode, installCmd, trimRegistry, intersectBuckets, repoKeyOf, nextSource, useGhTop, GH_TOP_URL, useAllData, useAllDl, mergeAll, allHits, allKeyOf, allStamp, hhmm, agoHours, AllCol, TokenBox, ALL_URL, ALL_DL_URL, TOKEN_URL, A_STEP, pageOf, suggestPool, matchNeeds, searchFeed, useSuggest, useSessions, SuggestPanel, SuggestRow, ScanBox, SUGGEST_URL, SESSIONS_URL, SCAN_URL, readPick, writePick, readDismiss, writeDismiss, ConsultPage, setConsult, useConsult, getConsult: () => ({ open: consultOpen, seed: consultSeed }), looksLikeQuestion, CONSULT_QUICK, isOfficialRow, npmPageOf, ghPageOf, WatchCard, setWatchH, getWatchH: () => watchH, clampWatchH, WATCH_MIN_H, InstalledList, WatchTabs, setWatchTab, useWatchTab, getWatchTab: () => watchTab, WATCH_TAB_KEY },
      inject: ['slots'],
      apply(ctx) {
        // 1) 左侧导航栏（和「任务看板」/「任务清单」同一排）：点它切到下面的主区域面板。
        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                { name: 'sidebar.panellist', id: PANEL_ID, order: 200, label: () => '每日推送' },
                NAV_ICON,
              ),
            ),
          'dsh-daily-push: sidebar nav',
        );

        // 2) 主区域面板，key 与导航 id 一致。
        ctx.effect(
          () =>
            ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: PANEL_ID }, DailyPushPanel),
            ),
          'dsh-daily-push: main panel',
        );

        // 3) 顺带仍挂一个更好侧边栏的 tab（装了 better-sidebar 时才有）。
        if (ctx.get('betterSidebar')) {
          ctx.effect(
            () =>
              ctx.get('betterSidebar').registerTab({
                id: TAB_ID,
                title: '每日推送',
                description: '每天一份插件简报：新出现的、涨得最快的、今日精选',
                icon: h(NAV_ICON, { size: 16 }),
                order: 40,
                single: true,
                component: () => h(DailyPushTab),
              }),
            'dsh-daily-push: sidebar tab',
          );
        }
      },
    };
  },
});
