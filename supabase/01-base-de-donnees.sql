-- =====================================================================
--  Nuit au Village : base de données Supabase (version 1)
--  À coller en entier dans Supabase > SQL Editor > New query, puis « Run ».
--  Ce script crée : les tables, les règles de sécurité, les actions du jeu,
--  le rangement des photos et la synchronisation en direct.
--  Principe : personne n'écrit directement dans les tables. Toutes les
--  actions passent par des fonctions qui vérifient les droits côté serveur
--  (seul le MJ peut changer la phase, un éliminé ne peut pas voter, etc.).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table public.salons (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique,                 -- code secret = mot de passe du salon
  nom               text not null check (char_length(nom) between 1 and 60),
  mj_id             uuid not null,                        -- identité invitée du MJ
  mj_pseudo         text not null check (char_length(mj_pseudo) between 1 and 30),
  etat              text not null default 'attente' check (etat in ('attente','en_cours','fini','ferme')),
  phase             text not null default 'nuit' check (phase in ('nuit','jour')),
  jour              int  not null default 1,
  deja_jour         boolean not null default false,       -- le compteur n'augmente qu'au passage au jour
  maire_id          uuid,
  vote_type         text check (vote_type in ('village','maire')),  -- null = aucun vote ouvert
  vote_anonyme      boolean not null default false,
  vote_modifiable   boolean not null default true,
  compte_votes      jsonb,                                -- { id_joueur: nombre de voix } pendant un vote
  dernier_resultat  jsonb,                                -- résultat du dernier vote clôturé
  minuteur_fin      timestamptz,                          -- heure de fin quand le minuteur tourne
  minuteur_reste    int,                                  -- secondes restantes quand il est en pause
  minuteur_visible  boolean not null default true,
  cree_le           timestamptz not null default now()
);

create table public.joueurs (
  id                 uuid primary key default gen_random_uuid(),
  salon_id           uuid not null references public.salons(id) on delete cascade,
  user_id            uuid not null,                       -- identité invitée du joueur
  pseudo             text not null check (char_length(pseudo) between 1 and 30),
  photo              text not null,                       -- chemin de la photo dans le rangement « photos »
  pret               boolean not null default false,
  vivant             boolean not null default true,
  expulse            boolean not null default false,      -- expulsé par le MJ ou parti de lui-même
  expulse_en_partie  boolean not null default false,      -- si oui : retour seulement à la prochaine partie
  parti              boolean not null default false,
  cree_le            timestamptz not null default now(),
  unique (salon_id, user_id)
);
create index joueurs_user_idx on public.joueurs(user_id);

alter table public.salons
  add constraint salons_maire_fk foreign key (maire_id) references public.joueurs(id) on delete set null;

create table public.votes (
  salon_id   uuid not null references public.salons(id)  on delete cascade,
  votant_id  uuid not null references public.joueurs(id) on delete cascade,
  cible_id   uuid not null references public.joueurs(id) on delete cascade,
  auto       boolean not null default false,              -- vote automatique pour soi-même à la clôture
  vote_le    timestamptz not null default clock_timestamp(), -- ordre chronologique des photos
  primary key (salon_id, votant_id)
);

create table public.historique (
  id        bigint generated always as identity primary key,
  salon_id  uuid not null references public.salons(id) on delete cascade,
  texte     text not null,
  cree_le   timestamptz not null default clock_timestamp()
);
create index historique_salon_idx on public.historique(salon_id, id);

-- ---------------------------------------------------------------------
-- 2. Petites fonctions d'aide (utilisées par les règles de sécurité)
-- ---------------------------------------------------------------------
create or replace function public.est_mj(p_salon uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from salons where id = p_salon and mj_id = auth.uid());
$$;

create or replace function public.est_membre(p_salon uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from joueurs where salon_id = p_salon and user_id = auth.uid());
$$;

create or replace function public.mon_joueur(p_salon uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select id from joueurs where salon_id = p_salon and user_id = auth.uid();
$$;

create or replace function public.vote_est_anonyme(p_salon uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select vote_anonyme from salons where id = p_salon), false);
$$;

-- Une photo est visible par son propriétaire et par les personnes
-- (MJ ou joueurs) qui partagent un salon avec lui.
create or replace function public.peut_voir_photo(p_dossier text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_dossier = auth.uid()::text
      or exists (
           select 1 from joueurs j
           join salons s on s.id = j.salon_id
           where j.user_id::text = p_dossier
             and s.etat <> 'ferme'
             and (s.mj_id = auth.uid()
                  or exists (select 1 from joueurs m where m.salon_id = s.id and m.user_id = auth.uid()))
         );
$$;

-- Fonctions internes (non appelables depuis le site)
create or replace function public._journal(p_salon uuid, p_texte text) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into historique(salon_id, texte) values (p_salon, p_texte);
$$;

create or replace function public._recompter(p_salon uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update salons set compte_votes = (
    select coalesce(jsonb_object_agg(cible_id, n), '{}'::jsonb)
    from (select cible_id, count(*) n from votes where salon_id = p_salon group by cible_id) x
  ) where id = p_salon and vote_type is not null;
$$;

-- Si un joueur sort du jeu pendant un vote : on retire son vote et les voix
-- contre lui ; ceux qui avaient voté pour lui peuvent revoter.
create or replace function public._retirer_voix(p_salon uuid, p_joueur uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; nom text;
begin
  delete from votes where salon_id = p_salon and votant_id = p_joueur;
  delete from votes where salon_id = p_salon and cible_id = p_joueur and votant_id <> p_joueur;
  get diagnostics n = row_count;
  if n > 0 then
    select pseudo into nom from joueurs where id = p_joueur;
    perform _journal(p_salon, format('Les %s voix contre %s sont annulées : ces joueurs peuvent voter à nouveau.', n, nom));
  end if;
  perform _recompter(p_salon);
end $$;

-- Vérifie que l'appelant est le MJ du salon et verrouille la ligne.
create or replace function public._salon_du_mj(p_salon uuid) returns public.salons
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons;
begin
  if auth.uid() is null then raise exception 'Identité invitée manquante : rechargez la page.'; end if;
  select * into s from salons where id = p_salon for update;
  if s.id is null then raise exception 'Salon introuvable.'; end if;
  if s.mj_id <> auth.uid() then raise exception 'Seul le maître du jeu peut faire cela.'; end if;
  if s.etat = 'ferme' then raise exception 'Ce salon est fermé.'; end if;
  return s;
end $$;

create or replace function public._nom_phase(s public.salons) returns text
language sql immutable as $$
  select case when s.phase = 'nuit' then 'Nuit ' else 'Jour ' end || s.jour;
$$;

-- ---------------------------------------------------------------------
-- 3. Actions : création et entrée dans un salon
-- ---------------------------------------------------------------------
create or replace function public.creer_salon(p_nom text, p_pseudo text)
returns table (salon_id uuid, code text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  mots text[] := array['LUNE','LOUP','NUIT','BRUME','CORBEAU','CHOUETTE','FORET','LANTERNE','CLOCHER','ETOILE','OMBRE','HIBOU'];
  alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- sans 0/O ni 1/I pour éviter les confusions
  c text; i int; nouvel uuid;
begin
  if auth.uid() is null then raise exception 'Identité invitée manquante : rechargez la page.'; end if;
  p_nom := btrim(coalesce(p_nom, '')); p_pseudo := btrim(coalesce(p_pseudo, ''));
  if p_pseudo = '' then raise exception 'Choisissez un pseudo de maître du jeu.'; end if;
  if p_nom = '' then p_nom := 'Salon de ' || p_pseudo; end if;
  if (select count(*) from salons where mj_id = auth.uid() and cree_le > now() - interval '1 day') >= 20 then
    raise exception 'Trop de salons créés aujourd''hui depuis cet appareil.';
  end if;
  loop
    c := mots[1 + floor(random() * array_length(mots, 1))::int] || '-';
    for i in 1..4 loop c := c || substr(alpha, 1 + floor(random() * length(alpha))::int, 1); end loop;
    exit when not exists (select 1 from salons where salons.code = c);
  end loop;
  insert into salons(code, nom, mj_id, mj_pseudo) values (c, left(p_nom, 60), auth.uid(), left(p_pseudo, 30))
  returning id into nouvel;
  perform _journal(nouvel, format('Salon « %s » créé par %s.', left(p_nom, 60), left(p_pseudo, 30)));
  return query select nouvel, c;
end $$;

-- Rejoindre (ou revenir) avec le code secret, un pseudo et une photo.
create or replace function public.rejoindre_salon(p_code text, p_pseudo text, p_photo text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; j joueurs; nb int;
begin
  if auth.uid() is null then raise exception 'Identité invitée manquante : rechargez la page.'; end if;
  select * into s from salons where code = upper(btrim(coalesce(p_code, ''))) for update;
  if s.id is null then raise exception 'Code secret inconnu. Vérifiez-le auprès du maître du jeu.'; end if;
  if s.etat = 'ferme' then raise exception 'Ce salon est fermé.'; end if;
  if s.mj_id = auth.uid() then raise exception 'Vous êtes le maître du jeu de ce salon.'; end if;

  select * into j from joueurs where salon_id = s.id and user_id = auth.uid();

  -- Retour après avoir quitté la page ou mis le téléphone en veille : rien ne change.
  if j.id is not null and not j.expulse then return j.id; end if;

  if s.etat <> 'attente' then
    if j.id is not null and j.expulse_en_partie then
      raise exception 'Vous avez quitté ou été retiré de cette partie. Vous pourrez revenir à la prochaine partie.';
    end if;
    raise exception 'La partie a déjà commencé : les entrées sont verrouillées.';
  end if;

  p_pseudo := btrim(coalesce(p_pseudo, ''));
  if p_pseudo = '' or char_length(p_pseudo) > 30 then raise exception 'Choisissez un pseudo de 1 à 30 caractères.'; end if;
  if coalesce(p_photo, '') = '' then raise exception 'Ajoutez une photo pour entrer dans le salon.'; end if;
  if p_photo not like auth.uid()::text || '/%' then raise exception 'Photo invalide.'; end if;
  if lower(p_pseudo) = lower(s.mj_pseudo) or exists (
       select 1 from joueurs where salon_id = s.id and not expulse and user_id <> auth.uid() and lower(pseudo) = lower(p_pseudo)) then
    raise exception 'Ce pseudo est déjà pris dans ce salon.';
  end if;
  select count(*) into nb from joueurs where salon_id = s.id and not expulse;
  if nb >= 100 then raise exception 'Ce salon est complet (100 joueurs).'; end if;

  if j.id is not null then   -- expulsé en salle d'attente : il peut revenir tout de suite
    update joueurs set expulse = false, expulse_en_partie = false, parti = false, pret = false,
                       vivant = true, pseudo = p_pseudo, photo = p_photo
     where id = j.id;
    perform _journal(s.id, format('%s revient dans le salon.', p_pseudo));
    return j.id;
  end if;

  insert into joueurs(salon_id, user_id, pseudo, photo) values (s.id, auth.uid(), p_pseudo, p_photo)
  returning id into j.id;
  perform _journal(s.id, format('%s rejoint le salon.', p_pseudo));
  return j.id;
end $$;

create or replace function public.changer_pret(p_salon uuid, p_pret boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update joueurs set pret = p_pret
   where salon_id = p_salon and user_id = auth.uid() and not expulse
     and exists (select 1 from salons where id = p_salon and etat = 'attente');
  if not found then raise exception 'Impossible de changer votre état « prêt » maintenant.'; end if;
end $$;

-- ---------------------------------------------------------------------
-- 4. Actions du maître du jeu
-- ---------------------------------------------------------------------
create or replace function public.lancer_partie(p_salon uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; total int; prets int;
begin
  s := _salon_du_mj(p_salon);
  if s.etat <> 'attente' then raise exception 'La partie est déjà lancée.'; end if;
  select count(*), count(*) filter (where pret) into total, prets from joueurs where salon_id = p_salon and not expulse;
  if total = 0 then raise exception 'Aucun joueur dans le salon.'; end if;
  if prets < total then raise exception 'Tous les joueurs doivent être prêts (% sur %).', prets, total; end if;
  update salons set etat = 'en_cours', phase = 'nuit', jour = 1, deja_jour = false, vote_type = null,
                    compte_votes = null, dernier_resultat = null, minuteur_fin = null, minuteur_reste = null
   where id = p_salon;
  perform _journal(p_salon, 'La partie commence. La nuit tombe sur le village.');
end $$;

create or replace function public.changer_phase(p_salon uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons;
begin
  s := _salon_du_mj(p_salon);
  if s.etat <> 'en_cours' then raise exception 'La partie n''est pas en cours.'; end if;
  if s.phase = 'nuit' then
    s.phase := 'jour'; if s.deja_jour then s.jour := s.jour + 1; end if; s.deja_jour := true;
  else
    s.phase := 'nuit';
  end if;
  update salons set phase = s.phase, jour = s.jour, deja_jour = s.deja_jour, dernier_resultat = null where id = p_salon;
  perform _journal(p_salon, format('%s (%s).', case when s.phase = 'jour' then 'Le jour se lève' else 'La nuit tombe' end, _nom_phase(s)));
end $$;

create or replace function public.changer_reglages(p_salon uuid, p_anonyme boolean default null,
                                                   p_modifiable boolean default null, p_minuteur_visible boolean default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons;
begin
  s := _salon_du_mj(p_salon);
  if p_anonyme is not null and p_anonyme <> s.vote_anonyme then
    perform _journal(p_salon, case when p_anonyme then 'Le MJ a activé le vote anonyme.' else 'Le MJ a désactivé le vote anonyme.' end);
  end if;
  if p_modifiable is not null and p_modifiable <> s.vote_modifiable then
    perform _journal(p_salon, case when p_modifiable then 'Le MJ a autorisé le changement de vote.' else 'Le MJ a interdit le changement de vote.' end);
  end if;
  update salons set vote_anonyme     = coalesce(p_anonyme, vote_anonyme),
                    vote_modifiable  = coalesce(p_modifiable, vote_modifiable),
                    minuteur_visible = coalesce(p_minuteur_visible, minuteur_visible)
   where id = p_salon;
end $$;

-- p_action : 'demarrer' (avec p_secondes, ou reprise si en pause), 'pause', 'zero'
create or replace function public.minuteur(p_salon uuid, p_action text, p_secondes int default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; reste int;
begin
  s := _salon_du_mj(p_salon);
  if p_action = 'demarrer' then
    reste := coalesce(p_secondes, s.minuteur_reste);
    if reste is null or reste <= 0 then raise exception 'Réglez d''abord un temps en faisant tourner les roues.'; end if;
    if reste > 999 * 60 + 59 then raise exception 'Temps trop long.'; end if;
    update salons set minuteur_fin = now() + make_interval(secs => reste), minuteur_reste = null where id = p_salon;
  elsif p_action = 'pause' then
    if s.minuteur_fin is null then return; end if;
    update salons set minuteur_reste = greatest(0, ceil(extract(epoch from s.minuteur_fin - now()))::int), minuteur_fin = null where id = p_salon;
  elsif p_action = 'zero' then
    update salons set minuteur_fin = null, minuteur_reste = null where id = p_salon;
  else
    raise exception 'Action de minuteur inconnue.';
  end if;
end $$;

-- p_action : 'eliminer', 'ressusciter', 'maire', 'expulser'
create or replace function public.action_joueur(p_salon uuid, p_joueur uuid, p_action text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; j joueurs;
begin
  s := _salon_du_mj(p_salon);
  select * into j from joueurs where id = p_joueur and salon_id = p_salon for update;
  if j.id is null or j.expulse then raise exception 'Joueur introuvable dans ce salon.'; end if;

  if p_action = 'expulser' then
    update joueurs set expulse = true, expulse_en_partie = (s.etat = 'en_cours'), pret = false where id = j.id;
    if s.maire_id = j.id then update salons set maire_id = null where id = p_salon; end if;
    perform _journal(p_salon, format('%s a été expulsé par le maître du jeu.', j.pseudo));
    perform _retirer_voix(p_salon, j.id);
    return;
  end if;

  if s.etat <> 'en_cours' then raise exception 'La partie n''est pas en cours.'; end if;

  if p_action = 'eliminer' then
    if not j.vivant then return; end if;
    update joueurs set vivant = false where id = j.id;
    perform _journal(p_salon, format('%s est éliminé.', j.pseudo));
    if s.maire_id = j.id then
      update salons set maire_id = null where id = p_salon;
      perform _journal(p_salon, format('%s n''est plus maire.', j.pseudo));
    end if;
    perform _retirer_voix(p_salon, j.id);
  elsif p_action = 'ressusciter' then
    if j.vivant then return; end if;
    update joueurs set vivant = true where id = j.id;
    perform _journal(p_salon, format('%s est ressuscité.', j.pseudo));
  elsif p_action = 'maire' then
    if not j.vivant then raise exception 'Un joueur éliminé ne peut pas devenir maire.'; end if;
    update salons set maire_id = j.id where id = p_salon;
    perform _journal(p_salon, format('%s devient maire.', j.pseudo));
  else
    raise exception 'Action inconnue.';
  end if;
end $$;

-- p_type : 'village' ou 'maire'
create or replace function public.ouvrir_vote(p_salon uuid, p_type text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons;
begin
  s := _salon_du_mj(p_salon);
  if s.etat <> 'en_cours' then raise exception 'La partie n''est pas en cours.'; end if;
  if s.vote_type is not null then raise exception 'Un vote est déjà ouvert.'; end if;
  if p_type not in ('village', 'maire') then raise exception 'Type de vote inconnu.'; end if;
  delete from votes where salon_id = p_salon;
  update salons set vote_type = p_type, compte_votes = '{}'::jsonb, dernier_resultat = null where id = p_salon;
end $$;

create or replace function public.cloturer_vote(p_salon uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s salons; maxi int; gagnants uuid[]; autos text[]; typ text; res text; suite text := ''; det text; resultat jsonb;
begin
  s := _salon_du_mj(p_salon);
  if s.vote_type is null then raise exception 'Aucun vote en cours.'; end if;

  -- Ceux qui n'ont pas voté votent automatiquement pour eux-mêmes.
  select coalesce(array_agg(pseudo order by cree_le), '{}') into autos from joueurs j
   where salon_id = p_salon and vivant and not expulse
     and not exists (select 1 from votes v where v.salon_id = p_salon and v.votant_id = j.id);
  insert into votes(salon_id, votant_id, cible_id, auto)
  select p_salon, j.id, j.id, true from joueurs j
   where salon_id = p_salon and vivant and not expulse
     and not exists (select 1 from votes v where v.salon_id = p_salon and v.votant_id = j.id);

  select coalesce(max(n), 0) into maxi from (select count(*) n from votes where salon_id = p_salon group by cible_id) x;
  select coalesce(array_agg(cible_id), '{}') into gagnants
    from (select cible_id from votes where salon_id = p_salon group by cible_id having count(*) = maxi) x;

  typ := case when s.vote_type = 'maire' then 'Élection du maire' else 'Vote du village' end;
  if maxi = 0 then res := 'Aucune voix';
  elsif cardinality(gagnants) = 1 then res := format('%s (%s voix)', (select pseudo from joueurs where id = gagnants[1]), maxi);
  else res := 'Égalité entre ' || (select string_agg(pseudo, ', ') from joueurs where id = any(gagnants));
  end if;

  if maxi > 0 and cardinality(gagnants) > 1 then
    suite := case when s.maire_id is not null
                  then format('Égalité : le maire %s doit départager.', (select pseudo from joueurs where id = s.maire_id))
                  else 'Égalité : sans maire, nouveau vote entre les joueurs à égalité.' end;
  end if;

  select string_agg(v1.pseudo || ' → ' || v2.pseudo, ', ' order by v.vote_le) into det
    from votes v join joueurs v1 on v1.id = v.votant_id join joueurs v2 on v2.id = v.cible_id
   where v.salon_id = p_salon;

  perform _journal(p_salon, format('%s · %s : %s%s — %s', _nom_phase(s), typ, res,
     case when cardinality(autos) > 0 then format(' · %s vote(s) automatique(s) pour soi-même (%s)', cardinality(autos), array_to_string(autos, ', ')) else '' end,
     coalesce(det, '')));

  if s.vote_type = 'maire' and cardinality(gagnants) = 1 and maxi > 0 then
    update salons set maire_id = gagnants[1] where id = p_salon;
    suite := format('%s devient maire.', (select pseudo from joueurs where id = gagnants[1]));
    perform _journal(p_salon, suite);
  end if;

  resultat := jsonb_build_object(
    'type', s.vote_type,
    'gagnants', to_jsonb(gagnants),
    'voix_max', maxi,
    'suite', suite,
    'anonyme', s.vote_anonyme,
    'comptes', (select coalesce(jsonb_object_agg(cible_id, n), '{}') from (select cible_id, count(*) n from votes where salon_id = p_salon group by cible_id) x),
    -- En vote anonyme, on ne garde que le nombre de voix : personne ne voit qui a voté.
    'votes', case when s.vote_anonyme then null else
               (select jsonb_agg(jsonb_build_object('votant', votant_id, 'cible', cible_id, 'auto', auto) order by vote_le)
                  from votes where salon_id = p_salon) end
  );

  delete from votes where salon_id = p_salon;
  update salons set vote_type = null, compte_votes = null, dernier_resultat = resultat where id = p_salon;
end $$;

create or replace function public.terminer_partie(p_salon uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _salon_du_mj(p_salon);
  delete from votes where salon_id = p_salon;
  update salons set etat = 'fini', vote_type = null, compte_votes = null, minuteur_fin = null, minuteur_reste = null where id = p_salon;
  perform _journal(p_salon, 'Fin de partie.');
end $$;

-- p_attente = false : « Relancer la partie » (nouvelle partie tout de suite)
-- p_attente = true  : « Rejouer ensemble » (retour en salle d'attente)
create or replace function public.nouvelle_partie(p_salon uuid, p_attente boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _salon_du_mj(p_salon);
  delete from votes where salon_id = p_salon;
  delete from historique where salon_id = p_salon;
  update joueurs set vivant = true, expulse = false, expulse_en_partie = false, parti = false,
                     pret = case when p_attente then false else pret end
   where salon_id = p_salon;
  update salons set etat = case when p_attente then 'attente' else 'en_cours' end,
                    phase = 'nuit', jour = 1, deja_jour = false, maire_id = null, vote_type = null,
                    compte_votes = null, dernier_resultat = null, minuteur_fin = null, minuteur_reste = null
   where id = p_salon;
  perform _journal(p_salon, case when p_attente then 'Nouvelle partie : retour en salle d''attente.'
                                 else 'Nouvelle partie : la nuit tombe sur le village.' end);
end $$;

-- ---------------------------------------------------------------------
-- 5. Actions des joueurs
-- ---------------------------------------------------------------------
create or replace function public.voter(p_salon uuid, p_cible uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; moi joueurs; c joueurs; deja uuid;
begin
  if auth.uid() is null then raise exception 'Identité invitée manquante : rechargez la page.'; end if;
  select * into s from salons where id = p_salon for update;
  if s.id is null or s.vote_type is null then raise exception 'Aucun vote en cours.'; end if;
  select * into moi from joueurs where salon_id = p_salon and user_id = auth.uid();
  if moi.id is null or moi.expulse then raise exception 'Vous ne faites pas partie de cette partie.'; end if;
  if not moi.vivant then raise exception 'Vous êtes éliminé : vous suivez le vote sans voter.'; end if;
  select * into c from joueurs where id = p_cible and salon_id = p_salon;
  if c.id is null or c.expulse or not c.vivant then raise exception 'Ce joueur ne peut pas recevoir de vote.'; end if;
  select cible_id into deja from votes where salon_id = p_salon and votant_id = moi.id;
  if deja is not null and not s.vote_modifiable then raise exception 'Votre vote est définitif.'; end if;
  insert into votes(salon_id, votant_id, cible_id) values (p_salon, moi.id, c.id)
  on conflict (salon_id, votant_id) do update set cible_id = excluded.cible_id, auto = false, vote_le = clock_timestamp();
  perform _recompter(p_salon);
end $$;

-- Quitter : le MJ ferme le salon pour tous ; un joueur sort du salon
-- (même règle de retour qu'une expulsion).
create or replace function public.quitter_salon(p_salon uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s salons; j joueurs;
begin
  if auth.uid() is null then raise exception 'Identité invitée manquante : rechargez la page.'; end if;
  select * into s from salons where id = p_salon for update;
  if s.id is null then return; end if;
  if s.mj_id = auth.uid() then
    update salons set etat = 'ferme', vote_type = null, compte_votes = null where id = p_salon;
    delete from votes where salon_id = p_salon;
    perform _journal(p_salon, 'Le maître du jeu a fermé le salon.');
    return;
  end if;
  select * into j from joueurs where salon_id = p_salon and user_id = auth.uid() for update;
  if j.id is null or j.expulse then return; end if;
  update joueurs set expulse = true, parti = true, pret = false, expulse_en_partie = (s.etat = 'en_cours') where id = j.id;
  if s.maire_id = j.id then update salons set maire_id = null where id = p_salon; end if;
  perform _journal(p_salon, format('%s a quitté la partie.', j.pseudo));
  perform _retirer_voix(p_salon, j.id);
end $$;

-- ---------------------------------------------------------------------
-- 6. Droits : lecture seule pour le site, écriture uniquement via les actions
-- ---------------------------------------------------------------------
alter table public.salons     enable row level security;
alter table public.joueurs    enable row level security;
alter table public.votes      enable row level security;
alter table public.historique enable row level security;

revoke all on public.salons, public.joueurs, public.votes, public.historique from anon, authenticated;
grant select on public.salons, public.joueurs, public.votes, public.historique to authenticated;

create policy "salon visible par son MJ et ses joueurs" on public.salons
  for select to authenticated using (mj_id = auth.uid() or public.est_membre(id));

create policy "joueurs visibles dans leur salon" on public.joueurs
  for select to authenticated using (public.est_mj(salon_id) or public.est_membre(salon_id));

-- En vote anonyme, un joueur ne voit que son propre vote (le nombre de voix
-- reste visible grâce à salons.compte_votes). Le MJ voit tout.
create policy "votes visibles selon le mode" on public.votes
  for select to authenticated using (
    public.est_mj(salon_id)
    or (public.est_membre(salon_id) and (not public.vote_est_anonyme(salon_id) or votant_id = public.mon_joueur(salon_id)))
  );

create policy "historique réservé au MJ" on public.historique
  for select to authenticated using (public.est_mj(salon_id));

-- Fonctions : on retire tout, puis on autorise seulement les actions du jeu.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.est_mj(uuid), public.est_membre(uuid), public.mon_joueur(uuid), public.vote_est_anonyme(uuid),
  public.peut_voir_photo(text),
  public.creer_salon(text, text), public.rejoindre_salon(text, text, text), public.changer_pret(uuid, boolean),
  public.lancer_partie(uuid), public.changer_phase(uuid), public.changer_reglages(uuid, boolean, boolean, boolean),
  public.minuteur(uuid, text, int), public.action_joueur(uuid, uuid, text),
  public.ouvrir_vote(uuid, text), public.cloturer_vote(uuid), public.terminer_partie(uuid),
  public.nouvelle_partie(uuid, boolean), public.voter(uuid, uuid), public.quitter_salon(uuid)
to authenticated;

-- ---------------------------------------------------------------------
-- 7. Photos : rangement privé « photos », un dossier par identité invitée
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "photos : déposer dans son dossier" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "photos : remplacer la sienne" on storage.objects
  for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "photos : supprimer la sienne" on storage.objects
  for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "photos : voir celles de son salon" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and public.peut_voir_photo((storage.foldername(name))[1]));

-- ---------------------------------------------------------------------
-- 8. Synchronisation en direct
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.salons, public.joueurs, public.votes, public.historique;
