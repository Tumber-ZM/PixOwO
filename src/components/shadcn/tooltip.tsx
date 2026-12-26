"use client"

import * as React from "react"
import { cn } from "./utils"
import { Tooltip as TooltipPrimitive } from "radix-ui"

function TooltipProvider({
  delayDuration = 350,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      disableHoverableContent
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  // An asChild trigger must preserve the control’s own data-slot and state styles.
  return <TooltipPrimitive.Trigger {...props} />
}

function TooltipContent({
  className,
  sideOffset = 7,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={10}
        hideWhenDetached
        className={cn("app-tip", className)}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }

export function Hint({ text, children, side = "top", shortcut }: {
  text: string
  children: React.ReactElement
  side?: "top" | "right" | "bottom" | "left"
  shortcut?: string
}) {
  const keys = text.match(/（(Esc|F|C|↑|↓|←|→)）$/i)
  const key = shortcut ?? keys?.[1]
  return <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent side={side}>
      {keys ? text.slice(0, -keys[0].length) : text}
      {key && <kbd>{key === "ArrowUp" ? "↑" : key === "ArrowDown" ? "↓" : key}</kbd>}
    </TooltipContent>
  </Tooltip>
}
