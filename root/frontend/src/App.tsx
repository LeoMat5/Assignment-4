import './App.css'
import DataBaseSelector from './components/DataBaseSelector'


function App() {
  return (
    <main className="app-shell">
      <header className="app-header">
        <h1>Assignment 4: Dictionary data and replication</h1>
        <p>Search and edit dictionary records in MongoDB or PostgreSQL.</p>
      </header>
      <DataBaseSelector />
    </main>
  )
}

export default App