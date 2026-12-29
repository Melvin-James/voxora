import { Dialog } from 'radix-ui';
import { Button } from '@/components/atoms/Button';

export function ArchitectureDialog() {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button variant="outline">Platform Foundation</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[1px]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-card border border-line bg-surface p-6 shadow-xl">
          <Dialog.Title className="text-lg font-semibold text-ink">
            Voxora Scaffolding Baseline
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm leading-relaxed text-ink-muted">
            The frontend and backend foundations are initialized and ready for incremental feature
            development. Authentication, rooms, live polling, and room chat will be implemented on
            dedicated feature branches.
          </Dialog.Description>
          <ul className="mt-4 space-y-2 text-sm text-ink">
            <li className="rounded-control border border-line bg-canvas px-3 py-2">
              <span className="font-medium">UI &amp; State:</span> React, TypeScript, Tailwind CSS,
              Radix UI, Redux Toolkit &amp; RTK Query
            </li>
            <li className="rounded-control border border-line bg-canvas px-3 py-2">
              <span className="font-medium">Real-Time &amp; API:</span> Socket.IO Client boundary
              and versioned Express REST API (`/api/v1`)
            </li>
          </ul>
          <div className="mt-6 flex justify-end">
            <Dialog.Close asChild>
              <Button variant="primary" size="sm">
                Close
              </Button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
