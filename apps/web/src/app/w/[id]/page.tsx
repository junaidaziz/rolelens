'use client';

import { useParams } from 'next/navigation';
import { Workspace } from '@/components/workspace';

export default function WorkspacePage() {
  const { id } = useParams<{ id: string }>();
  return <Workspace wid={id} />;
}
