import test from "node:test";
import assert from "node:assert/strict";
import { linkNewsToUniverse } from "../data/news_linker.js";

test("news linker only creates exact code or company-name links", () => {
  const universe = [{ symbol: "600000", name: "浦发银行" }, { symbol: "000001", name: "平安银行" }];
  assert.deepEqual(linkNewsToUniverse({ title: "浦发银行公告", content: "公司披露" }, universe), [{ symbol: "600000", name: "浦发银行", matchType: "EXACT_NAME", linkStrength: "HIGH", matchLocation: "TITLE", linkReason: "issuer_subject_or_action_in_title" }]);
  assert.deepEqual(linkNewsToUniverse({ title: "关注600000后续", content: "" }, universe), [{ symbol: "600000", name: "浦发银行", matchType: "EXACT_CODE", linkStrength: "HIGH", matchLocation: "TITLE", linkReason: "exact_security_code" }]);
  assert.deepEqual(linkNewsToUniverse({ title: "银行板块快讯", content: "" }, universe), []);
});

test("news linker separates issuer actions from incidental and ambiguous mentions", () => {
  const universe = [{ symbol: "601166", name: "兴业银行" }];
  assert.equal(linkNewsToUniverse({ title: "兴业银行发布2026年三季报", content: "" }, universe)[0].linkStrength, "HIGH");
  assert.equal(linkNewsToUniverse({ title: "银行股资金流向", content: "招商银行、兴业银行等居前" }, universe)[0].linkStrength, "MENTION");
  assert.equal(linkNewsToUniverse({ title: "加拿大皇家银行下调法国兴业银行目标价", content: "" }, universe)[0].linkReason, "ambiguous_entity_name");
  assert.equal(linkNewsToUniverse({ title: "行业动态", content: "兴业银行披露净利润同比下降" }, universe)[0].linkStrength, "MEDIUM");
  assert.equal(linkNewsToUniverse({ title: "行云科技获兴业银行2亿元回购贷款承诺", content: "" }, universe)[0].linkReason, "issuer_is_counterparty_not_subject");
});
