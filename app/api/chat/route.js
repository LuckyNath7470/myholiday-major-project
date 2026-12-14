import OpenAI from 'openai'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { buildSystemPrompt, buildItineraryContext } from '@/lib/ai/system-prompt'
import { TOOL_DEFINITIONS, getToolStatus, executeTool } from '@/lib/ai/tools/index'
import { checkGuardrails } from '@/lib/ai/guardrails'
import { calculateAge } from '@/lib/utils/age'

const openai = new OpenAI({
  apiKey: process.env.GEMINI_API_KEY,
  baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  maxRetries: 1,
  timeout: 20000
})

const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || 'gemini-3.1-flash-lite'

const groq = process.env.GROQ_API_KEY
  ? new OpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
      maxRetries: 1,
      timeout: 30000
    })
  : null

const GROQ_MODEL = process.env.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b'

async function createAICompletion(messages, providerState) {
  const request = {
    messages,
    tools: TOOL_DEFINITIONS,
    tool_choice: 'auto',
    response_format: { type: 'json_object' }
  }

  if (!providerState.useGroq) {
    try {
      console.log('[AI] Using Gemini')

      return await openai.chat.completions.create({
        ...request,
        model: CHAT_MODEL
      })
    } catch (error) {
      console.warn('[AI] Gemini failed:', error.status)

      const retryable =
        [408, 429, 500, 502, 503, 504].includes(error.status) ||
        ['APIConnectionError', 'APIConnectionTimeoutError'].includes(error.name)

      if (!groq || !retryable) {
        throw error
      }

      providerState.useGroq = true
      console.log('[AI] Switching to Groq backup')
    }
  }

  if (!groq) {
    throw new Error('Groq API key is not configured')
  }

  console.log('[AI] Using Groq')

  try {
    const response = await groq.chat.completions.create({
      model: GROQ_MODEL,
      messages,
      tools: TOOL_DEFINITIONS,
      tool_choice: 'auto',
      temperature: 0.2,
      max_completion_tokens: 8192,
      reasoning_effort: 'low',
      parallel_tool_calls: false
    })

    console.log('[AI] Groq response received')
    return response

  } catch (error) {
    console.error('[Groq Error]', {
      status: error.status,
      message: error.message,
      code: error.code,
      details: error.error
    })

    throw error
  }
}
const encoder = new TextEncoder()

function send(controller, obj) {
  controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'))
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function deepMergePlannerState(base, patch) {
  if (!isPlainObject(base)) return isPlainObject(patch) ? patch : {}
  if (!isPlainObject(patch)) return base

  const merged = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      merged[key] = deepMergePlannerState(base[key], value)
    } else {
      merged[key] = value
    }
  }
  return merged
}

const PHASE_COERCE = {
  intake: 'setup',
  anchor_selection: 'planning',
  drafting: 'planning',
  day_planning: 'planning',
  review: 'planning',
  complete: 'planning',
}

function normalisePlannerState(rawState, profile) {
  const merged = deepMergePlannerState({
    mode: null,
    phase: 'setup',
    trip_days: null,
    pace: null,
    budget_profile: 'unknown',
    day1_start_time: null,
    arrival_time_hint: null,
    hotel_status: 'unknown',
    selected_hotel_name: null,
    draft_generated: false,
    current_day: 1,
    current_cluster: 'none',
    // ── Quiz context fields ────────────────────────────────────
    travel_date_start: null,
    travel_date_end: null,
    group_size: null,
    preferred_styles: [],
    // ─────────────────────────────────────────────────────────
    needs: {
      must_do: [],
      must_avoid: [],
      dietary: profile?.dietary_restrictions || 'none',
      accessibility: profile?.accessibility_needs ? 'yes' : 'none',
    },
  }, rawState)

  // Coerce stale phase values from old sessions; 'setup' and 'planning' pass through as-is
  merged.phase = PHASE_COERCE[merged.phase] ?? merged.phase
  return merged
}

function extractPlannerStatePatch(value) {
  return isPlainObject(value) ? value : {}
}

function extractQuickReplies(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter((item) => isPlainObject(item) && typeof item.label === 'string' && typeof item.value === 'string')
    .map((item) => ({ label: item.label, value: item.value }))
}

function quickReply(label, value = label) {
  return { label, value }
}

function toTitleCase(value) {
  if (!value) return ''
  return value
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function normaliseOption(opt) {
  // Resolve price first so the notes fallback can reference it
  const resolvedPrice = opt.price ?? opt.price_estimate ?? 'Price not available'
  return {
    ...opt,
    type: opt.type ?? 'attraction',
    price: resolvedPrice,
    notes: opt.notes ?? ([resolvedPrice, opt.rating ? `${opt.rating}/5` : null].filter(Boolean).join(' · ') || ''),
  }
}

function formatTimeLabel(time24) {
  if (!time24) return null
  const [hourText, minute] = time24.split(':')
  let hour = Number(hourText)
  const period = hour >= 12 ? 'PM' : 'AM'
  hour = hour % 12 || 12
  return `${hour}:${minute} ${period}`
}

function buildInitMessage(destination, profile, known = null) {
  const city = destination.city
  const lines = [`${city} is a great pick for a well-planned getaway.`]
  if (!known?.knownDays) {
    lines.push('', 'How many days is the trip?')
  }
  return lines.join('\n')
}

async function geocodeItem(item, city, biasLat = null, biasLng = null) {
  // Prioritize new_name for activity updates, otherwise use name
  const effectiveName = item.new_name || item.name

  // Only skip if it already has coordinates AND this isn't a name update.
  if (item.lat && item.lng && !item.new_name) return

  const nameLower = effectiveName?.toLowerCase() || ''
  
  // 1. Identify logistic/generic nodes that shouldn't be pinned
  const logisticKeywords = ['departure', 'arrival', 'flight', 'check-in', 'check-out', 'transit', 'travel to', 'heading to']
  const isLogistics = logisticKeywords.some(kw => nameLower.includes(kw))
  
  // If it's a generic phrase like "Lunch at a local cafe", we also skip pinning
  const genericPhrases = ['local', 'authentic', 'vibrant', 'suggested', 'recommendation', 'nearby']
  const isGeneric = genericPhrases.some(kw => nameLower.includes(kw)) && (nameLower.includes('lunch') || nameLower.includes('dinner') || nameLower.includes('breakfast'))

  if (isLogistics || isGeneric) {
    if (isLogistics) {
      if (nameLower.includes('arrival') && nameLower.includes('check-in')) {
        item.type = 'hotel' // Per user preference
      } else {
        item.type = 'note'
      }
    } else {
      if (item.type === 'restaurant') item.type = 'food_recommendation'
      if (item.type === 'attraction') item.type = 'note'
    }
    // Remove any accidental coordinates that might have been passed
    delete item.lat
    delete item.lng
    return
  }

  // 2. Build a highly specific query by appending the city
  // This is the "Hard Bias" that prevents it from jumping to Canada/etc.
  const queryWithContext = `${effectiveName}, ${city}`

  const payload = {
    textQuery: queryWithContext,
    maxResultCount: 1,
  }

  // 3. Add Location Bias (as a preference)
  if (biasLat && biasLng) {
    payload.locationBias = {
      circle: {
        center: { latitude: biasLat, longitude: biasLng },
        radius: 50000.0 // Restored to 50km (max API bias)
      }
    }
  }

  try {
    console.log(`[GEOCODE] Searching with Context: "${queryWithContext}"`)
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': process.env.GOOGLE_PLACES_API_KEY,
        'X-Goog-FieldMask': 'places.displayName,places.location,places.formattedAddress'
      },
      body: JSON.stringify(payload)
    })

    const data = await res.json()

    if (data.places?.[0]?.location) {
      const loc = data.places[0].location
      item.lat = loc.latitude
      item.lng = loc.longitude
      console.log(`[GEOCODE] SUCCESS: Found "${data.places[0].displayName?.text}" at ${item.lat}, ${item.lng}`)

      // Refine type based on success
      if (!item.type || item.type === 'food_recommendation' || item.type === 'note') {
        item.type = (nameLower.includes('ramen') || nameLower.includes('sushi') || nameLower.includes('cafe')) 
          ? 'restaurant' 
          : 'attraction'
      }
    } else {
      console.warn(`[GEOCODE] FAILED: No results for query "${queryWithContext}"`)
    }
  } catch (err) {
    console.error(`[GEOCODE] ERROR for "${effectiveName}":`, err)
  }
}

// Robust JSON extractor: handles markdown code fences and doubled-JSON output
function extractJSON(raw) {
  if (!raw) return null
  // Strip markdown code fences (AI sometimes wraps JSON in ```json ... ```)
  const stripped = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim()
  // Fast path: try the whole string
  try { return JSON.parse(stripped) } catch { /* continue */ }
  // Slow path: find and parse just the first complete JSON object
  // (handles cases where the AI outputs two JSON blobs back-to-back)
  const start = stripped.indexOf('{')
  if (start === -1) return null
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < stripped.length; i++) {
    const c = stripped[i]
    if (esc) { esc = false; continue }
    if (c === '\\' && inStr) { esc = true; continue }
    if (c === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (c === '{') depth++
    if (c === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(stripped.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

export async function POST(request) {

  // Verify authenticated user
  const supabase = await createSupabaseServerClient()

  const {
    data: { user },
    error: authError
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return Response.json(
      { error: 'Please log in first' },
      { status: 401 }
    )
  }

  // Check premium membership
  const { data: membership, error: membershipError } =
    await supabase
      .from('premium_memberships')
      .select('plan')
      .eq('user_id', user.id)
      .maybeSingle()

  if (membershipError) {
    return Response.json(
      { error: 'Unable to verify membership' },
      { status: 500 }
    )
  }

  if (membership?.plan !== 'premium') {
    return Response.json(
      {
        error: 'Premium membership required',
        code: 'PREMIUM_REQUIRED'
      },
      { status: 403 }
    )
  }

  let { message, sessionId, destinationId, itinerary, quizContext } = await request.json()

  const userId = user.id

  if (!message || !destinationId || !userId) {
    return Response.json({ error: 'Missing required fields' }, { status: 400 })
  }

  const isInit = message === '__INIT__'
  const guard = isInit ? { blocked: false } : checkGuardrails(message)
  if (guard.blocked) {
    const body = JSON.stringify({
      type: 'result',
      data: {
        message: guard.reply,
        itinerary_updates: [],
        options: [],
        planner_state_patch: {},
        quick_replies: [],
      },
    }) + '\n'

    return new Response(body, {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
      },
    })
  }

  if (!process.env.GEMINI_API_KEY) {
    return Response.json({ error: 'GEMINI_API_KEY is not set' }, { status: 500 })
  }

  const stream = new ReadableStream({
    async start(controller) {
      try {
        const supabase = await createSupabaseServerClient()

        const { data: destination, error: destError } = await supabase
          .from('destinations')
          .select('*')
          .eq('id', destinationId)
          .single()

        if (destError || !destination) {
          send(controller, { type: 'error', message: 'Destination not found' })
          controller.close()
          return
        }

        const { data: profile } = await supabase
          .from('traveller_profiles')
          .select('*')
          .eq('user_id', userId)
          .single()

        let currentSessionId = sessionId
        let currentPlannerState = null

        if (!currentSessionId) {
          // [Singleton Enforcement] Check for existing active session first
          const { data: existing } = await supabase
            .from('chat_sessions')
            .select('id, planner_state')
            .eq('user_id', userId)
            .eq('destination_id', destinationId)
            .eq('status', 'active')
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()

          if (existing) {
            currentSessionId = existing.id
            currentPlannerState = normalisePlannerState(existing.planner_state, profile)
          } else {
            const { data: newSession, error: sessionError } = await supabase
              .from('chat_sessions')
              .insert({
                user_id: userId,
                destination_id: destinationId,
                status: 'active',
                planner_state: {},
              })
              .select('id, planner_state')
              .single()

            if (sessionError) {
              send(controller, { type: 'error', message: 'Failed to create session' })
              controller.close()
              return
            }

            currentSessionId = newSession.id
            currentPlannerState = normalisePlannerState(newSession.planner_state, profile)
          }

          // Pre-fill plannerState from quiz answers before sending the session ID.
          // deepMergePlannerState is sufficient — currentPlannerState is already fully normalised.
          if (quizContext) {
            const normalisedBudget = quizContext.budget
              ? quizContext.budget.toLowerCase()   // "Mid-range" → "mid-range"
              : null
            currentPlannerState = deepMergePlannerState(currentPlannerState, {
              trip_days: quizContext.trip_days ?? null,
              budget_profile: normalisedBudget ?? currentPlannerState.budget_profile,
              pace: quizContext.pace ?? null,
              travel_date_start: quizContext.travel_date_start ?? null,
              travel_date_end: quizContext.travel_date_end ?? null,
              group_size: quizContext.group_size ?? null,
              preferred_styles: quizContext.preferred_styles ?? [],
            })
          }

          send(controller, { type: 'session', sessionId: currentSessionId })
        } else {
          const { data: sessionRow } = await supabase
            .from('chat_sessions')
            .select('planner_state')
            .eq('id', currentSessionId)
            .single()

          currentPlannerState = normalisePlannerState(sessionRow?.planner_state, profile)
        }

        const { data: history } = await supabase
          .from('chat_messages')
          .select('role, content')
          .eq('session_id', currentSessionId)
          .order('created_at', { ascending: true })

        const dbHistory = (history ?? []).map((item) => ({
          role: item.role,
          content: item.content,
        }))

        if (isInit) {
          // Determine which values are already known from the quiz
          const knownDays = currentPlannerState.trip_days ?? null
          const knownBudget = currentPlannerState.budget_profile !== 'unknown'
            ? currentPlannerState.budget_profile
            : null

          // known is non-null only when both values came from quiz context
          const known = (knownDays && knownBudget)
            ? { knownDays, knownBudget: knownBudget.charAt(0).toUpperCase() + knownBudget.slice(1) }
            : null

          if (!known) {
            // No quiz data — return static greeting asking for days
            const initResponse = {
              message: buildInitMessage(destination, profile, null),
              itinerary_updates: [],
              options: [],
              planner_state_patch: { phase: 'setup' },
              quick_replies: [],
            }

            const nextPlannerState = normalisePlannerState(
              deepMergePlannerState(currentPlannerState, initResponse.planner_state_patch),
              profile
            )

            await supabase
              .from('chat_sessions')
              .update({ planner_state: nextPlannerState })
              .eq('id', currentSessionId)

            await supabase.from('chat_messages').insert([
              { session_id: currentSessionId, role: 'assistant', content: initResponse.message },
            ])

            send(controller, {
              type: 'result',
              sessionId: currentSessionId,
              data: initResponse,
            })
            return
          } else {
            // Quiz data exists — FAST TRACK: proceed to LLM loop with hidden instruction
            message = `Initialize: Start by greeting me with: "${destination.city} is a great pick for a well-planned getaway." and then immediately call your generate_itinerary tool to start the plan for ${known.knownDays} days at a ${known.knownBudget} budget. Once the itinerary is generated, provide a brief, friendly summary of what you've planned in your final response.`
            currentPlannerState.phase = 'planning'
            currentPlannerState.mode = 'quick_draft'
          }
        }

        // --- Calculate age for AI context ---
        if (profile) {
          profile.age = calculateAge(profile.date_of_birth)
        }

        const systemPrompt = buildSystemPrompt(destination, profile, currentPlannerState)
        const itineraryContext = buildItineraryContext(itinerary)
        const fullSystemPrompt = itineraryContext
          ? `${systemPrompt}\n${itineraryContext}`
          : systemPrompt

        const messages = [
          { role: 'system', content: fullSystemPrompt },
          ...dbHistory,
          { role: 'user', content: message },
        ]

        let finalContent = null
        let loopMessages = [...messages]
        const providerState = { useGroq: false }
        const MAX_TOOL_ROUNDS = 5
        const collectedUpdates = [] // accumulate modify_itinerary tool call args
        let generatedItinerary = null // capture generate_itinerary payload

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const response = await createAICompletion(
            loopMessages,
            providerState
          )

          const aiMsg = response.choices[0]?.message
          if (!aiMsg) break

          if (!aiMsg.tool_calls || aiMsg.tool_calls.length === 0) {
            finalContent = aiMsg.content
            break
          }

          loopMessages.push(aiMsg)

          for (const toolCall of aiMsg.tool_calls) {
            const toolName = toolCall.function.name
            const toolArgs = JSON.parse(toolCall.function.arguments)

            send(controller, {
              type: 'status',
              message: getToolStatus(toolName, toolArgs),
            })

            // Collect itinerary updates from the tool call args directly
            if (toolName === 'modify_itinerary' && toolArgs.updates?.length) {
              collectedUpdates.push(...toolArgs.updates)
            }
            // Capture full itinerary generation
            if (toolName === 'generate_itinerary' && toolArgs.itinerary_days?.length) {
              generatedItinerary = toolArgs.itinerary_days
            }

            let toolResult
            try {
              toolResult = await executeTool(toolName, toolArgs)
            } catch (err) {
              toolResult = { error: err.message }
            }

            loopMessages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              content: JSON.stringify(toolResult),
            })
          }
        }

        if (!finalContent) {
          send(controller, { type: 'error', message: 'AI did not return a final response' })
          controller.close()
          return
        }

        let parsed
        parsed = extractJSON(finalContent)
        if (!parsed) {
          // If content looks like raw JSON that failed to parse, show a friendly error
          // rather than dumping raw JSON into the chat
          const looksLikeJSON = typeof finalContent === 'string' && finalContent.trim().startsWith('{')
          parsed = {
            message: looksLikeJSON
              ? 'Sorry, I had trouble formatting my response. Please try again.'
              : (finalContent ?? 'Sorry, something went wrong. Please try again.'),
            itinerary_updates: [],
            options: [],
            planner_state_patch: {},
            quick_replies: [],
          }
        }

        parsed.itinerary_updates = [
          ...(parsed.itinerary_updates ?? []),
          ...collectedUpdates,
        ]

        // If the AI generated a full itinerary, attach it so frontend can overwrite state
        if (generatedItinerary) {
          parsed.overwrite_itinerary = generatedItinerary
        }

        // --- Geocoding coordinates dynamically ---
        // Use the destination from DB (already fetched above) as the authoritative city context.
        // This ensures "Little India" geocodes as "Little India Singapore" not a random city.
        const cityContext = destination?.city && destination?.country
          ? `${destination.city}, ${destination.country}`
          : destination?.city || ''
        const itemsToGeocode = []

        if (parsed.itinerary_updates) {
          itemsToGeocode.push(...parsed.itinerary_updates.filter(u => u.action === 'add' || u.action === 'update'))
        }
        if (parsed.overwrite_itinerary) {
          for (const day of parsed.overwrite_itinerary) {
            if (day.items) itemsToGeocode.push(...day.items)
          }
        }

        await Promise.all(itemsToGeocode.map(item => geocodeItem(item, cityContext, destination.latitude, destination.longitude)))
        // -----------------------------------------
        parsed.options = (parsed.options ?? []).map(normaliseOption)
        parsed.planner_state_patch = extractPlannerStatePatch(parsed.planner_state_patch)
        parsed.quick_replies = extractQuickReplies(parsed.quick_replies)
          .filter(qr => {
            const l = qr.label?.toLowerCase() || ''
            const v = qr.value?.toLowerCase() || ''
            return !l.includes('full itinerary') && !v.includes('full itinerary')
          })

        const nextPlannerState = normalisePlannerState(
          deepMergePlannerState(currentPlannerState, parsed.planner_state_patch),
          profile
        )

        await supabase
          .from('chat_sessions')
          .update({ planner_state: nextPlannerState })
          .eq('id', currentSessionId)

        const messagesToInsert = []
        if (!isInit) {
          messagesToInsert.push({ session_id: currentSessionId, role: 'user', content: message })
        }
        messagesToInsert.push({ session_id: currentSessionId, role: 'assistant', content: parsed.message ?? finalContent })

        await supabase.from('chat_messages').insert(messagesToInsert)

        send(controller, {
          type: 'result',
          sessionId: currentSessionId,
          data: parsed,
        })
      } catch (err) {
        send(controller, { type: 'error', message: err.message ?? 'Unexpected error' })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-cache',
    },
  })
}
