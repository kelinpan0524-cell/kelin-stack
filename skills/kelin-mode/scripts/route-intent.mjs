const writeAction = /^(?:(?:给|为(?!什么|啥)|把)[^不别勿如何怎能]+?)?(?:修复|修好|修掉|修\s*bug|优化|修改|改一下|改好|帮我改|新增|改成|修一下|实现|改造|重构|迁移|加上|写一个|做个|补上|删除|升级|(?:implement|build|add|fix|edit|write|refactor|migrate|update|create|change|modify|patch|delete|optimi[sz]e)\b)/i;
const inspection = /\bread[- ]?only\s+(?:inspection|inspect|check|investigation|analysis|examination|examine|verify|verification)\b|只读\s*(?:核查|验证|检视|查看|确认)/i;

function clauses(text) {
  return text.split(/[。！？!?；;，,\n]|\.\s+|\bthen\b|然后|接着|(?<![不别勿要])再|后(?=帮我|请)|(?<=研究|调研|分析|排查|评估)后/i);
}

function requestsWrite(clause) {
  // Only the head action of each request can authorize a write, not its object.
  const parts = clause.split(/\b(?:and|but)\b|并且?|但是?/i);
  const embedded = /^\s*(?:请问?|please\s+)?(?:怎么|如何|怎样|能否|能不能|是否|为什么|为啥|how\b|why\b)/i.test(parts[0]);
  return parts.some((part, index) => {
    if (index && embedded && !/^\s*(?:请|帮我|please\b|(?:can|could|would)\s+you\b)/i.test(part)) return false;
    const request = part.trimStart()
      .replace(/^(?:(?:can|could|would)\s+you\s+)?(?:(?:please|first|now|\w+ly)\s+)*/i, '')
      .replace(/^(?:(?:请|麻烦|先|帮我(?!改)|直接|顺手|立即|现在)\s*)+/, '');
    return writeAction.test(request);
  });
}

export function intent(text) {
  const explicitReadOnly = clauses(text).some(clause => {
    const at = clause.search(inspection);
    return at >= 0 && !requestsWrite(clause.slice(0, at));
  })
    || /只看|只分析不改|只查不改|仅分析|仅查看|只调研|只读(?=\s*(?:$|[:：，,。]|研究|评估|调研|分析|看看|检查|排查|做|查|审查|解释))|(?:别|不要|不|勿)(?:改|修改|动|写)(?:任何)?(?:代码|文件)?(?=$|[\s，,。.！!？?；;])/.test(text)
    || /\bread[- ]?only\b(?=\s*(?:$|[:,.!]|investigate|explain|trace|analyze))|\b(?:do\s+not|don'?t|without)\s+(?:edit|editing|modify|modifying|change|changing|write|writing)(?:\s+(?:any\s+)?(?:code|files?)\b|(?=$|[.,;!?]))|\bno\s+(?:code\s+)?(?:edits?|changes?|modifications?)\b/i.test(text);
  const hasWriteIntent = clauses(text).some(requestsWrite);
  const isAudit = /(只审不改|全仓审查|体检报告|\baudit\b|接手体检|哪里最容易出事)/i.test(text)
    || /(?:read[- ]?only\s+(?:code\s+)?review|(?:code\s+)?review\s+only|(?:only|just)\s+(?:do\s+a\s+)?(?:code\s+)?review|\b(?:review|inspect|check)\b.*\b(?:without|no)\s+(?:editing|changing|modifying|writing)\s+(?:code|files))/i.test(text)
    || (/^\s*(?:please\s+)?(?:review|inspect)\b/i.test(text) && !hasWriteIntent);
  const isExplicitDeepSearch = /(深度调研|多角度调研|全网调研|全面调研|竞品调研|行业调研|\bdeep[- ]?search\b|\bdeep[- ]?research\b)/i.test(text);
  const isInvestigateCue = isExplicitDeepSearch || /(研究|评估|能否|能不能|是否|为什么|如何|怎么|解释|\b(?:how|why|research)\b|调研|查一下|查清楚|排查一下|讲讲原理|怎么工作的|怎么跑的|怎么实现的|怎么判定的|为什么这样设计|为啥这么写|为什么这么写|梳理一下|解释一下|对比一下方案|\binvestigat(?:e|ion)\b|\bhow\s+does\b|\bwhy\s+(?:is|was|does|did)\b|\bexplain\b|\btrace\s+(?:how|why|the)\b)/i.test(text);
  const isExplicitSetup = !hasWriteIntent && !explicitReadOnly && !isInvestigateCue && !isAudit
    && /kelin[- ]?mode\s+setup|(?:接入|配置)\s*kelin|一键接入|环境检查|新手引导|^(?:请)?(?:setup|初始化)(?:项目|仓库)?[。.!]?$|^(?:please\s+)?set\s*up(?:\s+kelin[- ]?stack)?(?:\s+(?:(?:in|for|on)\s+)?(?:(?:this|the|my|our)\s+)?(?:project|repo(?:sitory)?))?[.!]?$/i.test(text);
  return { explicitReadOnly, hasWriteIntent, isExplicitSetup, isAudit, isExplicitDeepSearch, isInvestigateCue };
}
