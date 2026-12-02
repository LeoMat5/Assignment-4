import { Pool } from "pg"
import "dotenv/config"

const pool = new Pool({
    host: "localhost",
    port: 5433,
    database: "assignment_4",
    user: process.env.PGUSER,
    password: process.env.PGPASS
})

export default pool