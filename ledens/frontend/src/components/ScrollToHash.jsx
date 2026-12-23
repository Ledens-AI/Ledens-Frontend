import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// Los enlaces a una sección (/#galeria, /terminos#identificacion) también deben llegar a
// ella cuando se navega desde otra página sin recargar. Solo en esas dos rutas: en otras
// el fragmento lleva otra cosa (el token de una invitación, por ejemplo).
const SCROLL_PATHS = ['/', '/terminos'];

export default function ScrollToHash() {
  const { pathname, hash, key } = useLocation();
  useEffect(() => {
    if (!hash || !SCROLL_PATHS.includes(pathname)) return;
    document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [pathname, hash, key]);
  return null;
}
