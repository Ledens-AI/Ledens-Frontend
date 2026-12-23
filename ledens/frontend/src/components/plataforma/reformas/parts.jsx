import React from 'react';
import { Badge } from '../finanzas/ui.jsx';
import { QUALIFICATION, statusInfo } from './format.js';

export const Status = ({ id }) => { const s = statusInfo(id); return <Badge bg={s.bg} fg={s.fg} icon={s.icon}>{s.label}</Badge>; };
export const Qualification = ({ id }) => { const q = QUALIFICATION[id] || QUALIFICATION.sin_definir; return <Badge bg={q.bg} fg={q.fg} icon={q.icon}>{q.label}</Badge>; };
