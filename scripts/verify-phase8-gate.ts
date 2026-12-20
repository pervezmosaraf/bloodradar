// Legacy entry point. Phase-specific behavior is exercised by the isolated SQL suite.
console.info("Checking public connectivity only. Run npm run test:database for workflow verification.");
import "./test-db-connection";
