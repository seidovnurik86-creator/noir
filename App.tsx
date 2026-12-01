import { useEffect, useMemo, useRef, useState } from 'react'
import { Home, Search, Library, Download, Heart, Music2, Plus, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Volume2, MoreHorizontal, X, Upload, FileAudio, Trash2, ListMusic, Disc3, Headphones, ArrowDownToLine, Check, AlertCircle } from 'lucide-react'

type Track = { id:string; title:string; artist:string; album:string; genre:string; year:string; duration:number; audio:File; cover?:File; coverUrl?:string; audioUrl:string; added:number }
const formatTime = (n:number) => `${Math.floor((n||0)/60)}:${String(Math.floor((n||0)%60)).padStart(2,'0')}`
const titleFromFile = (name:string) => name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ')
const storedFavorites = () => { try { return JSON.parse(localStorage.getItem('sound-favs') || '[]') as string[] } catch { return [] } }

function App(){
  const [tracks,setTracks] = useState<Track[]>([])
  const [active,setActive] = useState<string>('')
  const [playing,setPlaying] = useState(false)
  const [currentTime,setCurrentTime] = useState(0)
  const [duration,setDuration] = useState(0)
  const [volume,setVolume] = useState(0.78)
  const [query,setQuery] = useState('')
  const [page,setPage] = useState('Home')
  const [favorites,setFavorites] = useState<string[]>(storedFavorites)
  const [downloads,setDownloads] = useState<string[]>([])
  const [recent,setRecent] = useState<string[]>([])
  const [shuffleOn,setShuffleOn] = useState(false)
  const [repeatOn,setRepeatOn] = useState(false)
  const [showFull,setShowFull] = useState(false)
  const [bitrate,setBitrate] = useState(192)
  const [toast,setToast] = useState('')
  const [busy,setBusy] = useState(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const coverTarget = useRef<string>('')
  const workerRef = useRef<Worker|null>(null)

  const current = tracks.find(t=>t.id===active)
  const filtered = useMemo(()=>tracks.filter(t=>`${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(query.toLowerCase())),[tracks,query])
  const shown = page==='Favorites' ? tracks.filter(t=>favorites.includes(t.id)) : page==='Downloads' ? tracks.filter(t=>downloads.includes(t.id)) : page==='Recently Played' ? recent.map(id=>tracks.find(t=>t.id===id)).filter(Boolean) as Track[] : filtered

  useEffect(()=>{ localStorage.setItem('sound-favs',JSON.stringify(favorites)) },[favorites])
  useEffect(()=>{ if(audioRef.current) audioRef.current.volume=volume },[volume])
  useEffect(()=>{ return ()=>tracks.forEach(t=>URL.revokeObjectURL(t.audioUrl)) },[])
  useEffect(()=>{ if(toast){const timer=setTimeout(()=>setToast(''),3200);return ()=>clearTimeout(timer)} },[toast])

  const notify=(s:string)=>setToast(s)
  const importFiles=(files:FileList|null)=>{
    if(!files) return
    const incoming=Array.from(files).filter(f=>f.type.startsWith('audio/'))
    if(!incoming.length){notify('No supported audio files selected');return}
    const created:Track[]=incoming.map(file=>{
      const id=crypto.randomUUID()
      return {id,title:titleFromFile(file.name),artist:'Unknown Artist',album:'Imported Music',genre:'—',year:'',duration:0,audio:file,audioUrl:URL.createObjectURL(file),added:Date.now()}
    })
    setTracks(prev=>[...created,...prev])
    setActive(prev=>prev||created[0]?.id||'')
    notify(`${created.length} track${created.length>1?'s':''} added to your library`)
  }
  const playTrack=(id:string)=>{
    setRecent(prev=>[id,...prev.filter(x=>x!==id)])
    setActive(id)
    setPlaying(true)
    setCurrentTime(0)
    setTimeout(()=>audioRef.current?.play().catch(()=>{setPlaying(false);notify('Playback could not start. Try tapping Play again.')}),40)
  }
  const togglePlay=()=>{
    if(!current){if(tracks.length)playTrack(tracks[0].id);else notify('Import audio files to start listening');return}
    if(playing){audioRef.current?.pause();setPlaying(false)}else{audioRef.current?.play().then(()=>setPlaying(true)).catch(()=>notify('Playback unavailable'))}
  }
  const nextTrack=(direction=1)=>{
    if(!tracks.length)return
    if(direction===1 && shuffleOn && tracks.length>1){const candidates=tracks.filter(t=>t.id!==active);const picked=candidates[Math.floor(Math.random()*candidates.length)];if(picked)playTrack(picked.id);return}
    const idx=tracks.findIndex(t=>t.id===active)
    const next=tracks[(idx+direction+tracks.length)%tracks.length]
    if(next)playTrack(next.id)
  }
  const onEnded=()=>{if(repeatOn && current){playTrack(current.id);return}nextTrack(1)}
  const removeTrack=(id:string)=>{
    const item=tracks.find(t=>t.id===id)
    if(item)URL.revokeObjectURL(item.audioUrl)
    setTracks(prev=>prev.filter(t=>t.id!==id))
    setFavorites(prev=>prev.filter(x=>x!==id))
    setDownloads(prev=>prev.filter(x=>x!==id))
    if(active===id){setActive('');setPlaying(false)}
  }
  const toggleFavorite=(id:string)=>setFavorites(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id])
  const downloadBlob=(blob:Blob,name:string)=>{const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}
  const downloadCover=(track:Track)=>{
    if(!track.cover){notify('Add a cover image to this track first');return}
    downloadBlob(track.cover,`${track.artist} - ${track.title} Cover.${track.cover.type.includes('png')?'png':'jpg'}`)
  }
  const addCover=(id:string)=>{coverTarget.current=id;coverInputRef.current?.click()}
  const onCoverChange=(e:React.ChangeEvent<HTMLInputElement>)=>{
    const file=e.target.files?.[0];const id=coverTarget.current
    if(file&&id)setTracks(prev=>prev.map(t=>t.id===id?{...t,cover:file,coverUrl:URL.createObjectURL(file)}:t))
    e.target.value=''
  }
  const toFloat=(buf:AudioBuffer,channel:number)=>{
    const data=buf.getChannelData(channel)
    return new Float32Array(data)
  }
  const convertMp3=async(track:Track,includeCover=false):Promise<Blob>=>{
    const ctx=new AudioContext()
    const buffer=await ctx.decodeAudioData(await track.audio.arrayBuffer())
    const left=toFloat(buffer,0), right=buffer.numberOfChannels>1?toFloat(buffer,1):undefined
    await ctx.close()
    return await new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./mp3.worker.ts',import.meta.url),{type:'module'})
      worker.onmessage=(ev)=>{
        if(ev.data.progress!==undefined){setToast(`Encoding MP3 · ${ev.data.progress}%`)}
        if(ev.data.done){worker.terminate();resolve(new Blob([ev.data.bytes],{type:'audio/mpeg'}))}
      }
      worker.onerror=()=>{worker.terminate();reject(new Error('Encoder failed'))}
      worker.postMessage({left,right,sampleRate:buffer.sampleRate,bitrate},right?[left.buffer,right.buffer]:[left.buffer])
    })
  }
  const addId3=(audio:Blob,track:Track,cover?:File):Blob=>{
    // Minimal ID3v2.3 UTF-8 text frames; artwork is separately provided in bundle if available.
    const frames:Uint8Array[]=[]
    const frame=(id:string,value:string)=>{
      if(!value)return
      const payload=new Uint8Array([3,...new TextEncoder().encode(value)])
      const f=new Uint8Array(10+payload.length);f.set(new TextEncoder().encode(id),0)
      f[4]=(payload.length>>>24)&255;f[5]=(payload.length>>>16)&255;f[6]=(payload.length>>>8)&255;f[7]=payload.length&255;f[8]=0;f[9]=0;f.set(payload,10);frames.push(f)
    }
    frame('TIT2',track.title);frame('TPE1',track.artist);frame('TALB',track.album);frame('TCON',track.genre);frame('TYER',track.year)
    const total=frames.reduce((n,f)=>n+f.length,0)
    const tag=new Uint8Array(10+total);tag.set([73,68,51,3,0,0,(total>>21)&127,(total>>14)&127,(total>>7)&127,total&127])
    let off=10;frames.forEach(f=>{tag.set(f,off);off+=f.length})
    return new Blob([tag,audio],{type:'audio/mpeg'})
  }
  const downloadMp3=async(track:Track)=>{
    setBusy(true);notify('Preparing MP3…')
    try{
      const blob=await convertMp3(track)
      const tagged=addId3(blob,track)
      downloadBlob(tagged,`${track.artist} - ${track.title}.mp3`)
      setDownloads(prev=>prev.includes(track.id)?prev:[track.id,...prev])
      notify('MP3 downloaded')
    }catch(err){console.error(err);notify('MP3 conversion failed. File may not decode in this browser.')}
    finally{setBusy(false)}
  }
  const downloadZip=async(track:Track)=>{
    setBusy(true);notify('Preparing bundle…')
    try{
      const {default:JSZip}=await import('jszip')
      const zip=new JSZip(),folder=zip.folder(`${track.artist} - ${track.title}`)
      const mp3=addId3(await convertMp3(track),track)
      folder?.file(`${track.artist} - ${track.title}.mp3`,mp3)
      if(track.cover)folder?.file(`cover.${track.cover.type.includes('png')?'png':'jpg'}`,track.cover)
      folder?.file('metadata.txt',`Title: ${track.title}\nArtist: ${track.artist}\nAlbum: ${track.album}\nYear: ${track.year||'—'}\nGenre: ${track.genre||'—'}\n`)
      const blob=await zip.generateAsync({type:'blob'})
      downloadBlob(blob,`${track.artist} - ${track.title}.zip`)
      setDownloads(prev=>prev.includes(track.id)?prev:[track.id,...prev])
      notify('Bundle downloaded')
    }catch(err){console.error(err);notify('Bundle creation failed')}
    finally{setBusy(false)}
  }

  const TrackRow=({track,index}:{track:Track,index:number})=><div className={`track-row ${active===track.id?'is-active':''}`} key={track.id}>
    <button className="row-cover" onClick={()=>playTrack(track.id)} title="Play track">{track.coverUrl?<img src={track.coverUrl}/>:<Music2/>}<span className="cover-play"><Play size={14} fill="currentColor"/></span></button>
    <div className="row-num">{active===track.id&&playing?<span className="eq"><i/><i/><i/></span>:index+1}</div>
    <div className="row-info" onClick={()=>playTrack(track.id)}><div className="row-title">{track.title}</div><div className="row-artist">{track.artist}</div></div>
    <div className="row-album">{track.album}</div>
    <div className="row-duration">{formatTime(track.duration)}</div>
    <div className="row-actions"><button title="Favorite" onClick={()=>toggleFavorite(track.id)} className={favorites.includes(track.id)?'liked':''}><Heart size={16} fill={favorites.includes(track.id)?'currentColor':'none'}/></button><button title="Download MP3" onClick={()=>downloadMp3(track)} disabled={busy}><ArrowDownToLine size={16}/></button><button title="Add cover" onClick={()=>addCover(track.id)}><Disc3 size={16}/></button><button title="Remove from library" onClick={()=>removeTrack(track.id)}><Trash2 size={16}/></button></div>
  </div>

  const sectionTitle=page==='Home'?'Made for your rotation':page==='Explore'?'Explore your library':page==='Favorites'?'Your favorites':page==='Downloads'?'Downloads':page
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Music2 size={18}/></div><span>SOUND</span></div>
      <div className="nav-label">LISTEN</div>
      <nav>
        {[[Home,'Home'],[Search,'Explore'],[Library,'Library'],[Download,'Downloads']] .map(([Icon,label]:any)=><button key={label} className={`nav-item ${page===label?'selected':''}`} onClick={()=>{setPage(label);setQuery('')}}><Icon size={18}/><span>{label}</span></button>)}
      </nav>
      <div className="nav-label collection-label">YOUR COLLECTION</div>
      <nav>
        {[[Heart,'Favorites'],[Headphones,'Recently Played']].map(([Icon,label]:any)=><button key={label} className={`nav-item ${page===label?'selected':''}`} onClick={()=>setPage(label)}><Icon size={18}/><span>{label}</span></button>)}
      </nav>
      <div className="sidebar-bottom"><div className="sidebar-note"><div className="note-icon"><Disc3 size={18}/></div><div><strong>Your sound, your space.</strong><span>Import music to get started.</span></div></div></div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="crumb">SOUND <span>/</span> {page.toUpperCase()}</div><div className="top-actions"><button className="search-pill" onClick={()=>{setPage('Explore');document.getElementById('search-field')?.focus()}}><Search size={16}/><span>Search music</span><kbd>⌘ K</kbd></button><button className="import-btn" onClick={()=>inputRef.current?.click()}><Plus size={16}/> Import</button></div></header>
      <section className="content">
        {page==='Home'&&<>
          <div className="welcome-line"><div><div className="eyebrow">YOUR MUSIC, UNFILTERED</div><h1>Find your <span>frequency.</span></h1><p className="intro">A space for the tracks that stay with you.</p></div><div className="welcome-art"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orb-core"><Headphones size={34}/></div></div></div>
          <div className="import-banner"><div className="import-banner-icon"><Upload size={21}/></div><div><h3>Bring your music in</h3><p>Import audio files from your device. Your library stays local.</p></div><button onClick={()=>inputRef.current?.click()}>Choose files <Plus size={15}/></button></div>
          <section className="section"><div className="section-heading"><div><div className="eyebrow">YOUR COLLECTION</div><h2>Recently added</h2></div><span className="section-count">{tracks.length} TRACKS</span></div>{tracks.length?<div className="track-table">{tracks.slice(0,8).map((t,i)=><TrackRow track={t} index={i}/>)}</div>:<EmptyState onImport={()=>inputRef.current?.click()}/>}</section>
          <section className="section"><div className="section-heading"><div><div className="eyebrow">ON REPEAT</div><h2>Saved for later</h2></div><span className="section-count">{favorites.length} SAVED</span></div>{favorites.length?<div className="cover-grid">{tracks.filter(t=>favorites.includes(t.id)).map(t=><AlbumCard track={t} onPlay={playTrack} onDownload={downloadMp3}/>)}</div>:<div className="soft-empty">Your favorites will live here. Tap the heart on any track.</div>}</section>
        </>}
        {page==='Explore'&&<><div className="page-intro"><div className="eyebrow">DISCOVER</div><h1>Explore your <span>library.</span></h1><p>Find something in your own collection.</p></div><div className="search-box"><Search size={19}/><input id="search-field" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search songs, artists, albums…" autoFocus/><button onClick={()=>setQuery('')}><X size={17}/></button></div>{filtered.length?<div className="track-table">{filtered.map((t,i)=><TrackRow track={t} index={i}/>)}</div>:<EmptyState onImport={()=>inputRef.current?.click()} message={query?'No matches found. Try a different search.':'Import music to search your collection.'}/>}</>}
        {page==='Library'&&<><div className="page-intro"><div className="eyebrow">COLLECTION</div><h1>Your <span>library.</span></h1><p>Everything you bring in, all in one place.</p></div><div className="library-cards"><button onClick={()=>setPage('Favorites')}><Heart/><span>Favorites</span><b>{favorites.length} tracks</b></button><button onClick={()=>setPage('Recently Played')}><Headphones/><span>Recently Played</span><b>{tracks.length} tracks</b></button><button onClick={()=>inputRef.current?.click()}><Upload/><span>Import Music</span><b>From your device</b></button></div>{tracks.length?<div className="track-table">{tracks.map((t,i)=><TrackRow track={t} index={i}/>)}</div>:<EmptyState onImport={()=>inputRef.current?.click()}/>}</>}
        {(page==='Favorites'||page==='Recently Played'||page==='Downloads')&&<><div className="page-intro"><div className="eyebrow">SOUND LIBRARY</div><h1>{page==='Favorites'?'Your favorites.':page==='Downloads'?'Downloads.':'Recently played.'}</h1><p>{page==='Favorites'?'The tracks you keep close.':page==='Downloads'?'Tracks you have downloaded in this session.':'Your imported tracks, ready to play.'}</p></div>{shown.length?<div className="track-table">{shown.map((t,i)=><TrackRow track={t} index={i}/>)}</div>:<EmptyState onImport={()=>inputRef.current?.click()} message={page==='Favorites'?'No favorites yet. Save a track with the heart button.':'Nothing here yet. Import music to get started.'}/>}</>}
      </section>
    </main>
    <div className="mobile-nav"><button onClick={()=>setPage('Home')} className={page==='Home'?'on':''}><Home/><span>Home</span></button><button onClick={()=>setPage('Explore')} className={page==='Explore'?'on':''}><Search/><span>Explore</span></button><button onClick={()=>setPage('Library')} className={page==='Library'?'on':''}><Library/><span>Library</span></button><button onClick={()=>setPage('Downloads')} className={page==='Downloads'?'on':''}><Download/><span>Downloads</span></button></div>
    <div className={`player ${current?'':'player-empty'}`}>
      <div className="player-track" onClick={()=>current&&setShowFull(true)}>{current?.coverUrl?<img src={current.coverUrl} className="player-cover"/>:<div className="player-cover cover-placeholder"><Music2/></div>}<div className="player-meta"><strong>{current?.title||'Nothing playing'}</strong><span>{current?.artist||'Import a track to begin'}</span></div>{current&&<button className={`heart-btn ${favorites.includes(current.id)?'liked':''}`} onClick={e=>{e.stopPropagation();toggleFavorite(current.id)}}><Heart size={17} fill={favorites.includes(current.id)?'currentColor':'none'}/></button>}</div>
      <div className="player-center"><div className="player-controls"><button className={shuffleOn?'control-active':''} onClick={()=>setShuffleOn(v=>!v)} title="Shuffle"><Shuffle size={16}/></button><button onClick={()=>nextTrack(-1)} title="Previous"><SkipBack size={18} fill="currentColor"/></button><button className="main-play" onClick={togglePlay}>{playing?<Pause size={18} fill="currentColor"/>:<Play size={18} fill="currentColor"/>}</button><button onClick={()=>nextTrack(1)} title="Next"><SkipForward size={18} fill="currentColor"/></button><button className={repeatOn?'control-active':''} onClick={()=>setRepeatOn(v=>!v)} title="Repeat"><Repeat size={16}/></button></div><div className="timeline"><span>{formatTime(currentTime)}</span><input type="range" min="0" max={duration||1} value={Math.min(currentTime,duration||1)} onChange={e=>{if(audioRef.current)audioRef.current.currentTime=Number(e.target.value)}}/><span>{formatTime(duration)}</span></div></div>
      <div className="player-right"><Volume2 size={17}/><input className="volume" type="range" min="0" max="1" step=".01" value={volume} onChange={e=>setVolume(Number(e.target.value))}/>{current&&<button onClick={()=>downloadMp3(current)} title="Download MP3"><ArrowDownToLine size={17}/></button>}<button title="More" onClick={()=>setShowFull(true)}><MoreHorizontal size={19}/></button></div>
    </div>
    {showFull&&current&&<div className="fullscreen"><button className="close-full" onClick={()=>setShowFull(false)}><X/></button><div className="full-art">{current.coverUrl?<img src={current.coverUrl}/>:<Music2 size={80}/>}</div><div className="full-meta"><h2>{current.title}</h2><p>{current.artist}</p></div><div className="full-progress"><div className="timeline"><span>{formatTime(currentTime)}</span><input type="range" min="0" max={duration||1} value={Math.min(currentTime,duration||1)} onChange={e=>{if(audioRef.current)audioRef.current.currentTime=Number(e.target.value)}}/><span>{formatTime(duration)}</span></div></div><div className="full-controls"><button onClick={()=>nextTrack(-1)}><SkipBack size={24}/></button><button className="main-play" onClick={togglePlay}>{playing?<Pause size={24}/>:<Play size={24}/>}</button><button onClick={()=>nextTrack(1)}><SkipForward size={24}/></button></div><div className="full-actions"><button onClick={()=>toggleFavorite(current.id)}><Heart fill={favorites.includes(current.id)?'currentColor':'none'}/> Favorite</button><button onClick={()=>downloadMp3(current)}><ArrowDownToLine/> MP3</button><button onClick={()=>downloadZip(current)}><Download/> Bundle</button><button onClick={()=>downloadCover(current)}><Disc3/> Cover</button><button onClick={()=>addCover(current.id)}><Upload/> Add cover</button></div><div className="bitrate-select">MP3 quality <select value={bitrate} onChange={e=>setBitrate(Number(e.target.value))}><option value={128}>128 kbps</option><option value={192}>192 kbps</option><option value={256}>256 kbps</option><option value={320}>320 kbps</option></select></div></div>}
    {toast&&<div className="toast"><Check size={16}/>{toast}</div>}
    <audio ref={audioRef} src={current?.audioUrl} onTimeUpdate={e=>setCurrentTime(e.currentTarget.currentTime)} onLoadedMetadata={e=>setDuration(e.currentTarget.duration||0)} onEnded={onEnded} onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)}/>
    <input ref={inputRef} type="file" accept="audio/*" multiple hidden onChange={e=>{importFiles(e.target.files);e.target.value=''}}/>
    <input ref={coverInputRef} type="file" accept="image/*" hidden onChange={onCoverChange}/>
  </div>

  function AlbumCard({track,onPlay,onDownload}:{track:Track,onPlay:(id:string)=>void,onDownload:(t:Track)=>void}){return <div className="album-card"><button className="album-art" onClick={()=>onPlay(track.id)}>{track.coverUrl?<img src={track.coverUrl}/>:<div className="album-placeholder"><Music2/></div>}<span className="album-play"><Play fill="currentColor"/></span></button><div className="album-title">{track.title}</div><div className="album-artist">{track.artist}</div><button className="album-download" onClick={()=>onDownload(track)}><Download size={14}/> MP3</button></div>}
  function EmptyState({onImport,message='Your library is waiting. Add your first tracks to start listening.'}:{onImport:()=>void,message?:string}){return <div className="empty-state"><div className="empty-icon"><FileAudio size={26}/></div><h3>Your music starts here</h3><p>{message}</p><button onClick={onImport}><Upload size={16}/> Import audio</button></div>}
}
export default App
