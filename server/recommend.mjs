/**
 * Free-text recommend over the Playbill catalog.
 * Implementation: server/recommend/ (parse → resolve → execute → rank).
 */
export {
  recommendCatalog,
  parseQuerySpec,
  parseRecommendIntent,
  summarizeIntent,
  specToPublicIntent,
  buildConstraintPlan,
  describeHardLocks,
  resolveQuery,
  executeQuery,
  rankRows,
} from "./recommend/index.mjs";
