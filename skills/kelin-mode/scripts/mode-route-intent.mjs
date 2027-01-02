const writeAction = /^(?:(?:给|为(?!什么|啥)|把|将|对|在)[^不别勿如何怎能，,。！？!?]+?)?(?:修复|修好|修掉|修\s*bug|优化|修改|改(?:一下|好|成|为|掉|个)|帮我改|新增|修一下|实现|改造|重构|迁移|加(?:上|一?个)|写一个|做一?个(?!(?:[^，,。：:]*?)(?:调研|研究|评估|分析|排查|审查|体检|背调|摸底|横评)(?=$|[，,。！!？?；;：:]))|补(?:上|齐|充)|删(?:除|掉)|升级|替换|(?:implement|build|add|fix|edit|write|refactor|migrate|update|create|change|modify|patch|delete|optimi[sz]e)\b)/i;

const readOnlyToken = /只读|\bread[- ]?only\b/i;
const readOnlyProductAttr = /^只读(?:的)?(?:报表|页面|视图|面板|角色|用户|账户|账号|权限|字段|接口|列表|组件|开关|属性|状态|表格|明细|数据|模式开关)|^read[- ]?only\s+(?:users?|roles?|accounts?|reports?|pages?|views?|panels?|dashboards?|widgets?|fields?|apis?|lists?|tables?|components?|permissions?|props?|attributes?)\b/i;

const stripPolite = (s) => s.trimStart()
  .replace(/^(?:(?:can|could|would)\s+you\s+)?(?:(?:please|first|now|then|\w+ly)\s+)*/i, '')
  .replace(/^(?:(?:请|麻烦|先|再|(?:能不能|能否)(?=\s*帮我)|帮我(?!改)|直接|顺手|顺便|一并|同时|立即|现在)\s*)+/, '');

// Fail-safe read-only scope: an inquiry/explanation or negation head governs bare coordinated verbs until an explicit request opener.
const inquiryScopeHead = new RegExp([
  /^(?:请问?\s*)?(?:怎么|如何|怎样|能否|能不能|是否|为什么|为啥|(?:how|why|whether)\b)/i.source,
  /^(?:说明|解释|讲讲|讲解|介绍|阐述|梳理|分析|研究|调研|评估|看看|查一下|查清楚|排查|探讨|讨论|概述|总结|描述|告诉我)(?:一下|清楚|详细)?[^，,。！？!?;；]*?(?:如何|怎么|怎样|能否|能不能|是否|为什么|为啥)/i.source,
  /^(?:explain|describe|outline|summari[sz]e|detail|clarify|discuss|investigate|research|analy[sz]e|explore|trace|check|evaluate|assess|show(?:\s+(?:me|us))?|tell(?:\s+(?:me|us))?)(?:\s+(?:briefly|clearly|in\s+detail|to\s+(?:me|us)))?\s+(?:how|why|whether)\b/i.source,
].join('|'), 'i');

const negatedHead = /^(?:不要|别|勿|不可|不得|切勿|不要去|无需|不用|do\s+not\b|don'?t\b|never\b|without\b|no\b)/i;
const negatedWriteAction = /^(?:不要|别|勿|不可|不得|切勿|不要去|do\s+not\s+|don'?t\s+|never\s+|without\s+)(?:修复|修好|修改|改|改动|动|写|优化|提交|重构|新增|实现|删除|升级|(?:fix|edit|modify|change|write|optimi[sz]e|commit|refactor|add|implement|delete|update)\b)/i;
const positiveRequestOpener = /^\s*(?:(?:and|or)\s+)?(?:先|再)?\s*(?:请|帮我|麻烦|顺手|顺便|一并|直接|立即|现在|please\b|(?:can|could|would)\s+you\b)/i;

const setupAction = /^(?:(?:给|为(?!什么|啥)|把|将|对)[^不别勿如何怎能是否吗？?]+?)?(?:(?:(?:执行|运行|跑一下|跑|启动|调用|run\s+)\s*[:：]?\s*)?[`"'“‘]?\/?kelin[- ]?mode\s+setup[`"'”’]?|(?:一键)?(?:接入|配置)\s*kelin|一键接入|环境检查|新手引导|(?:setup|初始化)(?:项目|仓库)?[。.!]?$|set\s*up(?:\s+kelin[- ]?stack)?(?:\s+(?:(?:in|for|on)\s+)?(?:(?:this|the|my|our)\s+)?(?:project|repo(?:sitory)?))?[.!]?$)/i;
const setupMention = /\/?kelin[- ]?mode\s+setup|(?:接入|配置)\s*kelin|一键接入|\bsetup\b/i;
const setupQuestionTail = /[？?]|(?:会|将)(?:动|改|修改|影响)|什么|哪些|为什么|为啥|怎么|如何|能否|能不能|是否|好不好|行不行|值不值得|适不适合|吗(?=$|[，,。！!？?；;])/;

const splitSentences = (text) => text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/).filter((s) => s.trim());
const splitClauses = (sentence) => {
  const sep = inquiryScopeHead.test(stripPolite(sentence))
    ? /\bbut\b|然后|接着|但是?|不过/i
    : /\bbut\b|然后|接着|但是?|不过|(?<=研究|调研|分析|排查|评估|定位|确认|确认原因|查清|查明|看完|核查)后|后(?=帮我|请|直接|顺手|顺便|立即|一并)/i;
  return sentence.split(sep).filter((c) => c.trim());
};

function scanClause(clause) {
  const parts = clause.split(/\b(?:and\s+then|and|or|then)\b|并且?|或者?|、|[,，]|(?<![不别勿要])再/i).filter((p) => p.trim());
  if (!parts.length) return { writes: false, negatesWrite: false };
  let blocked = inquiryScopeHead.test(stripPolite(parts[0]));
  let writes = false;
  let negatesWrite = false;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const cleaned = stripPolite(part);
    if (i > 0 && positiveRequestOpener.test(part)) blocked = false;
    if (negatedHead.test(cleaned)) {
      blocked = true;
      if (negatedWriteAction.test(cleaned)) negatesWrite = true;
      continue;
    }
    if (!blocked && writeAction.test(cleaned)) writes = true;
  }
  return { writes, negatesWrite };
}

function requestsSetup(clause) {
  const head = stripPolite(clause);
  return Boolean(head && !setupQuestionTail.test(head) && setupAction.test(head));
}

export function intent(text) {
  const sentences = splitSentences(text);
  const clauses = sentences.flatMap(splitClauses);
  const scans = clauses.map(scanClause);
  const hasWriteIntent = scans.some((s) => s.writes);
  const hasNegatedWrite = scans.some((s) => s.negatesWrite);
  const explicitReadOnly = (!hasWriteIntent && hasNegatedWrite)
    || clauses.some((clause) => {
      const at = clause.search(readOnlyToken);
      if (at < 0) return false;
      return !readOnlyProductAttr.test(clause.slice(at)) && !scanClause(clause.slice(0, at)).writes;
    })
    || /只看|只分析不改|只查不改|仅分析|仅查看|只调研|(?:先)?(?:别|不要|不|勿|切勿)(?:改(?:动)?|修改|动|写)(?:(?:任何)?(?:(?:源)?代码|文件)(?:(?:和|与|及|或|、)[^，,。.！!？?；;]{1,12})?)?(?=$|[\s，,。.！!？?；;]|也(?:不|别|勿))/.test(text)
    || /\b(?:do\s+not|don'?t|without)\s+(?:edit|editing|modify|modifying|change|changing|write|writing|fix|fixing)(?:\s+(?:any\s+)?(?:source\s+)?(?:code|files?)(?:\s+(?:and|or)\s+[a-z0-9_-]+)?\b|(?=$|[.,;!?]))|\bno\s+(?:code\s+)?(?:edits?|changes?|modifications?)\b/i.test(text);
  const isAudit = /(只审不改|全仓审查|体检报告|\baudit\b|接手体检|哪里最容易出事)/i.test(text)
    || /(?:read[- ]?only\s+(?:code\s+)?review|(?:code\s+)?review\s+only|(?:only|just)\s+(?:do\s+a\s+)?(?:code\s+)?review|\b(?:review|inspect|check)\b.*\b(?:without|no)\s+(?:editing|changing|modifying|writing)\s+(?:code|files))/i.test(text)
    || (/^\s*(?:please\s+)?(?:review|inspect)\b/i.test(text) && !hasWriteIntent);
  const isExplicitDeepSearch = /(深度调研|多角度调研|全网调研|全面调研|多渠道调研|跨渠道调研|跨平台调研|竞品调研|行业调研|市场调研|口碑调研|文献调研|论文调研|全网摸底|全景背调|企业背调|公司背调|\bdeep[- ]?search\b|\bdeep[- ]?research\b)/i.test(text);
  const isSetupInquiry = sentences.some((sentence) => setupMention.test(sentence) && setupQuestionTail.test(sentence));
  const isPureQuestion = sentences.length > 0 && sentences.every((s) => inquiryScopeHead.test(stripPolite(s)) || /[？?]$/.test(s.trim()));
  const isInvestigateCue = isExplicitDeepSearch || isSetupInquiry || /(研究|评估|能否|能不能|是否|为什么|如何|怎么|解释|了解一下|想了解|会(?:动|改|修改|影响)(?:什么|哪些)|好不好|行不行|值不值得|适不适合|有没有必要|(?:可以|能|会)[^，,。！？!?]{0,16}吗(?=$|[？?])|\b(?:how|why|research)\b|调研|查一下|查清楚|排查一下|讲讲原理|怎么工作的|怎么跑的|怎么实现的|怎么判定的|为什么这样设计|为啥这么写|为什么这么写|梳理一下|解释一下|对比一下方案|\binvestigat(?:e|ion)\b|\bhow\s+does\b|\bwhy\s+(?:is|was|does|did)\b|\bexplain\b|\btrace\s+(?:how|why|the)\b)/i.test(text);
  const isExplicitSetup = !hasWriteIntent && !explicitReadOnly && !isAudit
    && sentences.some((sentence) => !(setupMention.test(sentence) && setupQuestionTail.test(sentence)) && splitClauses(sentence).some(requestsSetup));
  return { explicitReadOnly, hasWriteIntent, isExplicitSetup, isAudit, isExplicitDeepSearch, isInvestigateCue, isPureQuestion };
}
