import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import { semesterStatus, goToSemester } from "./semesterWorkspace.js";

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("Fatal React render error", error, info);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error?.message || String(this.state.error);
    return (
      <div style={{minHeight:"100vh",display:"grid",placeItems:"center",background:"#f6f4ef",fontFamily:"system-ui, sans-serif",padding:24}}>
        <div style={{maxWidth:720,width:"100%",background:"#fff",border:"1px solid #ddd7ca",borderRadius:12,padding:24,boxShadow:"0 10px 35px rgba(0,0,0,.08)"}}>
          <h2 style={{marginTop:0}}>Интерфейс не смог загрузиться</h2>
          <p>Рабочие данные не изменены. Ошибка произошла только при отображении страницы.</p>
          <pre style={{whiteSpace:"pre-wrap",background:"#f7f7f7",padding:12,borderRadius:8,overflow:"auto"}}>{message}</pre>
          <button onClick={() => window.location.reload()} style={{padding:"9px 14px",border:0,borderRadius:8,background:"#1e3a5f",color:"white",fontWeight:700,cursor:"pointer"}}>Перезагрузить страницу</button>
        </div>
      </div>
    );
  }
}

function SemesterEntry(){
  const params=new URLSearchParams(window.location.search);
  const admin=window.location.pathname==='/admin'||window.location.pathname.startsWith('/admin/')||window.location.hash==='#admin';
  const choose=admin&&(params.get('chooseSemester')==='1'||!['1','2'].includes(params.get('semester')));
  const [status,setStatus]=React.useState(null), [error,setError]=React.useState('');
  const load=()=>{setError('');semesterStatus().then(setStatus).catch(e=>setError(e.message));};
  React.useEffect(()=>{if(choose)load();},[choose]);
  if(!choose)return <App/>;
  const target=admin?(window.location.pathname.startsWith('/admin')?window.location.pathname:'/admin'):window.location.pathname;
  return <main style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:24,fontFamily:'system-ui,sans-serif',color:'#173556'}}>
    <section style={{width:'min(100%,720px)',background:'white',border:'1px solid #dedbd1',borderRadius:16,padding:28}}>
      <h1 style={{margin:'0 0 8px'}}>Расписание КТМУ</h1><p style={{margin:'0 0 24px',color:'#586372'}}>Выберите семестр</p>
      <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(210px,1fr))',gap:12}}>
        <button style={{padding:20,textAlign:'left',background:'#1e3a5f',color:'white',border:0,borderRadius:10,cursor:'pointer',fontSize:18,fontWeight:700}} onClick={()=>goToSemester(1,target)}>1 семестр<div style={{fontWeight:400,fontSize:13,marginTop:8}}>Существующее расписание</div></button>
        <button disabled={!status?.secondExists} style={{padding:20,textAlign:'left',background:status?.secondExists?'#1e3a5f':'#e9e9e6',color:status?.secondExists?'white':'#6d7176',border:0,borderRadius:10,cursor:status?.secondExists?'pointer':'default',fontSize:18,fontWeight:700}} onClick={()=>goToSemester(2,target)}>2 семестр<div style={{fontWeight:400,fontSize:13,marginTop:8}}>{status?.secondExists?'Открыть расписание':status?'Ещё не создан. Создаётся в редакторе 1 семестра.':'Проверка…'}</div></button>
      </div>
      {error&&<p role="alert">{error} <button onClick={load}>Повторить</button></p>}
    </section>
  </main>;
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <AppErrorBoundary>
    <SemesterEntry />
  </AppErrorBoundary>
);
