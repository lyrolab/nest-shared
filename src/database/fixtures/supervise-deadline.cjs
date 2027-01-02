const {
  TestDatabaseSession,
} = require("../../../dist/database/helpers/test-database-session")

const headroomMs = 5000

// The runtime derives per-query limits from the time left, so they expire together with the work
// deadline and either one may report first. Headroom leaves the deadline as the only one to fire.
module.exports = function superviseDeadline() {
  const { connect, query } = TestDatabaseSession.prototype
  TestDatabaseSession.prototype.connect = function (timeoutMs) {
    return connect.call(this, timeoutMs + headroomMs)
  }
  TestDatabaseSession.prototype.query = function (
    text,
    values,
    phase,
    timeoutMs,
  ) {
    const limits = text.includes("set_config('statement_timeout'")
      ? values.map((value) => String(Number(value) + headroomMs))
      : values
    return query.call(this, text, limits, phase, timeoutMs + headroomMs)
  }
}
